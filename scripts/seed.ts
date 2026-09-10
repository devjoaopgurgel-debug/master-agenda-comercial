import type { Db } from '../lib/server/db';
import { hashPassword } from '../lib/server/security';
import { addDays, dateKey } from '../lib/domain';
export async function seedDemo(db: Db) {
  if ((await db.query('SELECT id FROM profiles LIMIT 1')).rows.length) return;
  const hash = await hashPassword('MasterDemo!2026');
  const names = ['Georginia', 'Carlos', 'Maria', 'Pedro'];
  const ids: string[] = [];
  for (const name of names) {
    const r = await db.query<{ id: string }>(
      'INSERT INTO profiles(name,email,password_hash,role,commercial_area,demo) VALUES($1,$2,$3,$4,$5,true) RETURNING id',
      [
        name,
        `${name.toLowerCase()}@demo.master.local`,
        hash,
        name === 'Georginia' ? 'ADMIN' : 'VENDEDOR',
        (
          {
            Carlos: 'CASAMENTO',
            Maria: 'FORMATURA',
            Pedro: 'CORPORATIVO',
          } as Record<string, string>
        )[name] || null,
      ],
    );
    ids.push(r.rows[0].id);
  }
  const clients = [
    'Ana & Rafael',
    'Turma de Medicina · 2027',
    'Grupo Horizonte',
    'Helena · 15 anos',
    'Batizado do Theo',
    'Marina & Lucas',
    'Colégio Novo Tempo',
    'Ateliê Aurora',
    'Beatriz · 30 anos',
    'Isabela & Miguel',
    'Turma de Direito · 2026',
    'Família Oliveira',
  ];
  const categories = [
    'Casamento',
    'Formatura',
    'Corporativo',
    'Aniversário',
    'Batizado',
  ];
  const types = ['Visita', 'Reunião', 'Call', 'Tarefa'];
  await db.transaction(async (tx) => {
    await tx.query("SELECT set_config('app.user_id',$1,true)", [ids[0]]);
    for (let i = 0; i < 30; i++) {
      const day = addDays(
        dateKey(),
        i < 7
          ? 0
          : i < 20
            ? 1 + Math.floor((i - 7) / 4)
            : -1 - Math.floor((i - 20) / 4),
      );
      const hour = 9 + (i % 7);
      const owner = ids[1 + (i % 3)];
      const status =
        i >= 23
          ? 'REALIZADA'
          : i === 21
            ? 'NAO_REALIZADA'
            : i === 22
              ? 'CANCELADA'
              : 'PENDENTE';
      await tx.query(
        `INSERT INTO appointments(client,category,type,starts_at,ends_at,owner_id,location,notes,status,reason,demo) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,true)`,
        [
          clients[i % clients.length],
          categories[i % 5],
          types[i % 4],
          `${day}T${String(hour).padStart(2, '0')}:00:00-03:00`,
          `${day}T${String(hour).padStart(2, '0')}:45:00-03:00`,
          owner,
          i % 4 === 2 ? 'Google Meet' : 'Espaço Master',
          'DEMO — Cliente e compromisso fictícios para apresentação.',
          status,
          status === 'NAO_REALIZADA'
            ? 'Cliente solicitou reagendamento.'
            : status === 'CANCELADA'
              ? 'Data do evento alterada pelo cliente.'
              : '',
        ],
      );
    }
  });
  console.log('Dados DEMO criados: Georginia, Carlos, Maria e Pedro.');
}
