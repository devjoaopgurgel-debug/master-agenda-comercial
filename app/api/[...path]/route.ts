import { z } from 'zod';
import {
  login,
  logout,
  forgot,
  resetPassword,
  requireUser,
  requireAdmin,
} from '@/lib/server/auth';
import { HttpError, requireOrigin } from '@/lib/server/security';
import {
  listAppointments,
  getAppointment,
  saveAppointment,
  deleteAppointment,
  listDeletedAppointments,
} from '@/lib/server/appointments';
import {
  listTeam,
  saveMember,
  revokeSessions,
  teamHistory,
  archivePreview,
  archiveMember,
} from '@/lib/server/team';
import { asUser, database } from '@/lib/server/db';
import { csvCell, STATUS_LABEL, type Notification } from '@/lib/domain';
import {
  integrationStatus,
  startGoogle,
  googleCallback,
  disconnectGoogle,
  exportSheets,
} from '@/lib/server/google';
import { processJobs, materializeReminders } from '@/lib/server/jobs';
import {
  createInvitation,
  listInvitations,
  changeInvitation,
  validateInvitation,
  activateInvitation,
} from '@/lib/server/invitations';
import {
  changeOpportunityStage,
  commercialSummary,
  listTargets,
  saveTarget,
  targetHistory,
} from '@/lib/server/commercial';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
type Context = { params: Promise<{ path: string[] }> };
async function handler(request: Request, context: Context) {
  try {
    const { path } = await context.params;
    const key = path.join('/');
    const method = request.method;
    const url = new URL(request.url);
    if (key === 'jobs' && method === 'GET') {
      if (
        !process.env.CRON_SECRET ||
        request.headers.get('authorization') !==
          `Bearer ${process.env.CRON_SECRET}`
      )
        throw new HttpError(401, 'Não autorizado.');
      return Response.json(await processJobs());
    }
    if (method !== 'GET') requireOrigin(request);
    async function body() {
      const text = await request.text();
      if (text.length > 20000)
        throw new HttpError(413, 'Solicitação muito grande.');
      return JSON.parse(text);
    }
    let result: unknown;
    if (key === 'auth/login' && method === 'POST')
      result = await login(await body());
    else if (key === 'auth/invitation' && method === 'POST')
      result = await validateInvitation(await body());
    else if (key === 'auth/activate' && method === 'POST')
      result = await activateInvitation(await body());
    else if (key === 'auth/logout' && method === 'POST')
      result = await logout();
    else if (key === 'auth/forgot' && method === 'POST')
      result = await forgot(await body());
    else if (key === 'auth/reset' && method === 'POST')
      result = await resetPassword(await body());
    else {
      const user = await requireUser();
      if (key === 'auth/me' && method === 'GET') result = user;
      else if (key === 'appointments' && method === 'GET')
        result = await listAppointments(user, url.searchParams);
      else if (key === 'appointments' && method === 'POST')
        result = await saveAppointment(user, await body());
      else if (key === 'appointments/deleted' && method === 'GET')
        result = await listDeletedAppointments(user);
      else if (
        path[0] === 'appointments' &&
        path.length === 2 &&
        method === 'GET'
      )
        result = await getAppointment(user, path[1]);
      else if (
        path[0] === 'appointments' &&
        path.length === 2 &&
        method === 'PUT'
      )
        result = await saveAppointment(user, await body(), path[1]);
      else if (
        path[0] === 'appointments' &&
        path.length === 2 &&
        method === 'DELETE'
      )
        result = await deleteAppointment(user, path[1], await body());
      else if (
        path[0] === 'appointments' &&
        path[2] === 'status' &&
        path.length === 3 &&
        method === 'PATCH'
      )
        result = await saveAppointment(user, await body(), path[1], true);
      else if (
        path[0] === 'opportunities' &&
        path[2] === 'stage' &&
        path.length === 3 &&
        method === 'PATCH'
      )
        result = await changeOpportunityStage(user, path[1], await body());
      else if (key === 'targets' && method === 'GET')
        result = await listTargets(
          user,
          url.searchParams.get('year'),
          url.searchParams.get('month'),
        );
      else if (path[0] === 'targets' && path.length === 2 && method === 'PUT')
        result = await saveTarget(user, path[1], await body());
      else if (
        path[0] === 'targets' &&
        path[2] === 'history' &&
        path.length === 3 &&
        method === 'GET'
      )
        result = await targetHistory(user, path[1]);
      else if (key === 'commercial/report' && method === 'GET')
        result = await commercialSummary(user, url.searchParams);
      else if (key === 'commercial/csv' && method === 'GET') {
        const report = await commercialSummary(user, url.searchParams);
        const data = [
          ['Cliente', 'Vendedor', 'Área', 'Evento', 'Valor', 'Data da venda'],
          ...report.sales.map((sale) => [
            sale.client,
            sale.owner_name,
            sale.category,
            sale.type,
            sale.opportunity_value || 0,
            sale.opportunity_closed_at
              ? new Date(sale.opportunity_closed_at).toISOString()
              : '',
          ]),
        ];
        return new Response(
          '\uFEFF' + data.map((row) => row.map(csvCell).join(';')).join('\r\n'),
          {
            headers: {
              'Content-Type': 'text/csv; charset=utf-8',
              'Content-Disposition': 'attachment; filename="master-vendas.csv"',
              'Cache-Control': 'no-store',
            },
          },
        );
      } else if (key === 'invitations' && method === 'GET')
        result = await listInvitations(user);
      else if (key === 'invitations' && method === 'POST')
        result = await createInvitation(user, await body());
      else if (
        path[0] === 'invitations' &&
        path.length === 3 &&
        ['resend', 'cancel'].includes(path[2]) &&
        method === 'POST'
      )
        result = await changeInvitation(
          user,
          path[1],
          path[2] as 'resend' | 'cancel',
        );
      else if (
        path[0] === 'team' &&
        path.length === 3 &&
        path[2] === 'archive-preview' &&
        method === 'GET'
      )
        result = await archivePreview(user, path[1]);
      else if (path[0] === 'team' && path.length === 2 && method === 'DELETE')
        result = await archiveMember(user, path[1], await body());
      else if (
        path[0] === 'team' &&
        path.length === 3 &&
        path[2] === 'revoke-sessions' &&
        method === 'POST'
      )
        result = await revokeSessions(user, path[1]);
      else if (
        path[0] === 'team' &&
        path.length === 3 &&
        path[2] === 'history' &&
        method === 'GET'
      )
        result = await teamHistory(user, path[1]);
      else if (key === 'team' && method === 'GET')
        result = await listTeam(user);
      else if (key === 'team' && method === 'POST')
        result = await saveMember(user, await body());
      else if (path[0] === 'team' && path.length === 2 && method === 'PUT')
        result = await saveMember(user, await body(), path[1]);
      else if (key === 'notifications' && method === 'GET') {
        await materializeReminders(user.id);
        result = await asUser(
          user,
          async (tx) =>
            (
              await tx.query<Notification>(
                'SELECT id,title,body,read_at,created_at,appointment_id FROM notifications ORDER BY created_at DESC LIMIT 100',
              )
            ).rows,
        );
      } else if (key === 'notifications/read' && method === 'POST') {
        await asUser(user, (tx) =>
          tx.query(
            'UPDATE notifications SET read_at=now() WHERE read_at IS NULL',
          ),
        );
        result = { ok: true };
      } else if (key === 'integrations' && method === 'GET')
        result = await integrationStatus(user);
      else if (key === 'google/connect' && method === 'POST')
        result = { url: await startGoogle(user) };
      else if (key === 'google/callback' && method === 'GET') {
        await googleCallback(user, url.searchParams);
        return Response.redirect(
          new URL('/configuracoes?google=connected', request.url),
        );
      } else if (key === 'google/disconnect' && method === 'POST')
        result = await disconnectGoogle(user);
      else if (key === 'google/sync' && method === 'POST') {
        await (
          await database()
        ).query(
          `INSERT INTO integration_jobs(appointment_id,user_id,version) SELECT id,owner_id,version FROM appointments WHERE owner_id=$1 ON CONFLICT(appointment_id,user_id,version,action) DO UPDATE SET completed_at=NULL,available_at=now(),attempts=0`,
          [user.id],
        );
        result = {
          message:
            'Sincronização solicitada. O agendador processará os compromissos.',
        };
      } else if (key === 'reports/sheets' && method === 'POST') {
        requireAdmin(user);
        result = await exportSheets(
          user,
          await listAppointments(user, url.searchParams),
        );
      } else if (key === 'reports/csv' && method === 'GET') {
        const rows = await listAppointments(user, url.searchParams);
        const data = [
          [
            'Cliente',
            'Vendedor',
            'Categoria',
            'Tipo',
            'Início',
            'Fim',
            'Status',
            'Motivo',
          ],
          ...rows.map((a) => [
            a.client,
            a.owner_name,
            a.category,
            a.type,
            new Date(a.starts_at).toISOString(),
            new Date(a.ends_at).toISOString(),
            STATUS_LABEL[a.status],
            a.reason,
          ]),
        ];
        return new Response(
          '\uFEFF' + data.map((r) => r.map(csvCell).join(';')).join('\r\n'),
          {
            headers: {
              'Content-Type': 'text/csv; charset=utf-8',
              'Content-Disposition':
                'attachment; filename="master-compromissos.csv"',
              'Cache-Control': 'no-store',
            },
          },
        );
      } else throw new HttpError(404, 'Recurso não encontrado.');
    }
    return Response.json(result, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    if (error instanceof HttpError)
      return Response.json(
        { error: error.message, ...error.details },
        { status: error.status },
      );
    if (error instanceof z.ZodError)
      return Response.json(
        {
          error: error.issues[0]?.message || 'Revise os dados informados.',
          fields: z.treeifyError(error),
        },
        { status: 400 },
      );
    if (error instanceof SyntaxError)
      return Response.json({ error: 'Solicitação inválida.' }, { status: 400 });
    if ((error as { constraint?: string }).constraint === 'last_active_admin')
      return Response.json(
        { error: 'O último ADMIN ativo deve ser preservado.' },
        { status: 400 },
      );
    if ((error as { code?: string }).code === '23505')
      return Response.json(
        { error: 'Este registro já existe. Confira o e-mail informado.' },
        { status: 409 },
      );
    console.error('API error', {
      name: error instanceof Error ? error.name : 'Unknown',
      code: (error as { code?: string }).code,
    });
    return Response.json(
      { error: 'Não foi possível concluir. Tente novamente.' },
      { status: 500 },
    );
  }
}
export {
  handler as GET,
  handler as POST,
  handler as PUT,
  handler as PATCH,
  handler as DELETE,
};
