import { z } from 'zod';
import { requireAdmin, requireUser } from '@/lib/server/auth';
import { database } from '@/lib/server/db';
import { hashPassword, HttpError, requireOrigin } from '@/lib/server/security';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type DbRow = Record<string, unknown>;

async function inventory(
  query: <T = DbRow>(sql: string, params?: unknown[]) => Promise<{ rows: T[] }>,
) {
  const tables = (
    await query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables
       WHERE table_schema='public' AND table_type='BASE TABLE'
       ORDER BY table_name`,
    )
  ).rows.map((row) => row.table_name);
  const counts: Record<string, number> = {};
  for (const table of tables) {
    const escaped = table.replaceAll('"', '""');
    const result = await query<{ count: string }>(
      `SELECT count(*)::text AS count FROM "${escaped}"`,
    );
    counts[table] = Number(result.rows[0]?.count || 0);
  }
  const profiles = await query(
    `SELECT id,name,email,role,status,active,demo,created_at,last_login_at
       FROM profiles ORDER BY created_at,id`,
  );
  const appointments = await query(
    `SELECT a.demo,p.email AS owner,count(*)::text AS count,
            min(a.created_at) AS first_created,max(a.created_at) AS last_created
       FROM appointments a JOIN profiles p ON p.id=a.owner_id
      GROUP BY a.demo,p.email ORDER BY p.email,a.demo`,
  );
  const invitations = await query(
    `SELECT i.id,p.email,i.state,i.created_at,i.sent_at,i.accepted_at
       FROM invitations i JOIN profiles p ON p.id=i.user_id
      ORDER BY i.created_at`,
  );
  const foreignKeys = await query(
    `SELECT tc.table_name AS source_table,kcu.column_name AS source_column,
            ccu.table_name AS target_table,ccu.column_name AS target_column,
            rc.delete_rule
       FROM information_schema.table_constraints tc
       JOIN information_schema.key_column_usage kcu
         ON tc.constraint_name=kcu.constraint_name AND tc.constraint_schema=kcu.constraint_schema
       JOIN information_schema.constraint_column_usage ccu
         ON ccu.constraint_name=tc.constraint_name AND ccu.constraint_schema=tc.constraint_schema
       JOIN information_schema.referential_constraints rc
         ON rc.constraint_name=tc.constraint_name AND rc.constraint_schema=tc.constraint_schema
      WHERE tc.constraint_type='FOREIGN KEY' AND tc.table_schema='public'
      ORDER BY tc.table_name,kcu.column_name`,
  );
  const migrations = await query(
    'SELECT name,applied_at FROM schema_migrations ORDER BY name',
  );
  return {
    tables,
    counts,
    profiles: profiles.rows,
    appointments: appointments.rows,
    invitations: invitations.rows,
    foreignKeys: foreignKeys.rows,
    migrations: migrations.rows,
  };
}

function responseError(error: unknown) {
  if (error instanceof HttpError)
    return Response.json({ error: error.message }, { status: error.status });
  if (error instanceof z.ZodError)
    return Response.json(
      { error: error.issues[0]?.message || 'Dados inválidos.' },
      { status: 400 },
    );
  console.error('Production preparation error', {
    name: error instanceof Error ? error.name : 'Unknown',
    code: (error as { code?: string }).code,
  });
  return Response.json(
    { error: 'A operação não foi concluída.' },
    { status: 500 },
  );
}

export async function GET() {
  try {
    const user = await requireUser();
    requireAdmin(user);
    const db = await database();
    return Response.json(await inventory(db.query.bind(db)), {
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (error) {
    return responseError(error);
  }
}

export async function POST(request: Request) {
  try {
    requireOrigin(request);
    const user = await requireUser();
    requireAdmin(user);
    const input = z
      .object({
        email: z.literal('joaopmaster1@gmail.com'),
        name: z.string().trim().min(2).max(100),
        password: z.string().min(10).max(256),
      })
      .strict()
      .parse(await request.json());
    const passwordHash = await hashPassword(input.password);
    const db = await database();
    const result = await db.transaction(async (tx) => {
      await tx.exec(
        'LOCK TABLE profiles,appointments IN SHARE ROW EXCLUSIVE MODE',
      );
      const profiles = (
        await tx.query<{ id: string; email: string; demo: boolean }>(
          'SELECT id,email,demo FROM profiles ORDER BY created_at,id FOR UPDATE',
        )
      ).rows;
      const unrelated = profiles.filter(
        (profile) =>
          profile.email !== input.email &&
          !profile.demo &&
          !profile.email.endsWith('@demo.master.local') &&
          !profile.email.endsWith('@test.invalid'),
      );
      if (unrelated.length)
        throw new HttpError(
          409,
          'A limpeza foi interrompida porque existem perfis não classificados como dados de preparação.',
        );
      const account = (
        await tx.query<{ id: string }>(
          `INSERT INTO profiles(name,phone,email,password_hash,role,commercial_area,status,active,demo)
           VALUES($1,'',$2,$3,'ADMIN',NULL,'ATIVO',true,false)
           ON CONFLICT(email) DO UPDATE SET
             name=excluded.name,phone='',password_hash=excluded.password_hash,role='ADMIN',
             commercial_area=NULL,status='ATIVO',active=true,demo=false
           RETURNING id`,
          [input.name, input.email, passwordHash],
        )
      ).rows[0];
      const oldProfileIds = profiles
        .filter(
          (profile) =>
            profile.id !== account.id &&
            (profile.demo ||
              profile.email.endsWith('@demo.master.local') ||
              profile.email.endsWith('@test.invalid')),
        )
        .map((profile) => profile.id);
      const appointmentIds = (
        await tx.query<{ id: string }>(
          `SELECT id FROM appointments
            WHERE demo OR owner_id=ANY($1::uuid[])
            ORDER BY id FOR UPDATE`,
          [oldProfileIds],
        )
      ).rows.map((row) => row.id);
      await tx.query(
        'DELETE FROM notifications WHERE appointment_id=ANY($1::uuid[]) OR user_id=ANY($2::uuid[])',
        [appointmentIds, oldProfileIds],
      );
      await tx.query(
        'DELETE FROM integration_jobs WHERE appointment_id=ANY($1::uuid[]) OR user_id=ANY($2::uuid[])',
        [appointmentIds, oldProfileIds],
      );
      await tx.query(
        'DELETE FROM appointment_history WHERE appointment_id=ANY($1::uuid[]) OR actor_id=ANY($2::uuid[])',
        [appointmentIds, oldProfileIds],
      );
      await tx.query('DELETE FROM appointments WHERE id=ANY($1::uuid[])', [
        appointmentIds,
      ]);
      await tx.query(
        'DELETE FROM invitations WHERE user_id=ANY($1::uuid[]) OR created_by=ANY($1::uuid[])',
        [oldProfileIds],
      );
      await tx.query(
        'DELETE FROM team_history WHERE user_id=ANY($1::uuid[]) OR actor_id=ANY($1::uuid[])',
        [oldProfileIds],
      );
      for (const table of [
        'sessions',
        'password_resets',
        'google_connections',
        'oauth_states',
      ])
        await tx.query(
          `DELETE FROM ${table} WHERE user_id=ANY($1::uuid[]) OR user_id=$2`,
          [oldProfileIds, account.id],
        );
      await tx.query(
        `DELETE FROM mail_outbox
          WHERE lower(recipient) LIKE '%@demo.master.local'
             OR lower(recipient) LIKE '%@test.invalid'`,
      );
      await tx.query('DELETE FROM auth_attempts');
      await tx.query('DELETE FROM profiles WHERE id=ANY($1::uuid[])', [
        oldProfileIds,
      ]);
      await tx.query(
        `INSERT INTO team_history(user_id,actor_id,changes)
         VALUES($1,$1,$2)`,
        [
          account.id,
          JSON.stringify({
            account: { before: null, after: 'ADMIN_INICIAL' },
            status: { before: null, after: 'ATIVO' },
          }),
        ],
      );
      const remaining = (
        await tx.query<{ total: string; valid: string }>(
          `SELECT count(*)::text AS total,
                  count(*) FILTER(WHERE email=$1 AND role='ADMIN' AND status='ATIVO' AND active AND NOT demo)::text AS valid
             FROM profiles`,
          [input.email],
        )
      ).rows[0];
      if (remaining.total !== '1' || remaining.valid !== '1')
        throw new Error('Validação final de perfis falhou.');
      for (const table of [
        'appointments',
        'appointment_history',
        'notifications',
        'integration_jobs',
        'invitations',
        'sessions',
        'password_resets',
        'google_connections',
        'oauth_states',
      ]) {
        const count = (
          await tx.query<{ count: string }>(
            `SELECT count(*)::text AS count FROM ${table}`,
          )
        ).rows[0].count;
        if (count !== '0')
          throw new Error(`Validação final falhou em ${table}.`);
      }
      return {
        removedProfiles: oldProfileIds.length,
        removedAppointments: appointmentIds.length,
        accountId: account.id,
      };
    });
    return Response.json(result, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    return responseError(error);
  }
}
