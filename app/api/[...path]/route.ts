import { readSellerLeads } from '@/lib/server/seller-leads';
import { previewPage } from '@/lib/report-catalog';
import { z } from 'zod';
import {
  login,
  logout,
  forgot,
  resetPassword,
  requireUser,
} from '@/lib/server/auth';
import { HttpError, requireOrigin } from '@/lib/server/security';
import { requireSpecialCapability, specialSection } from '@/lib/server/special-access';
import { readTechnicalView } from '@/lib/server/technical-settings';
import { isTechnicalTab } from '@/lib/technical-settings';
import { isLeadTab } from '@/lib/commercial-leads';
import { changeLeadClassification, readLeadDetail, readLeadHistoryDetail, readLeadView } from '@/lib/server/commercial-leads';
import { isLocalReviewDemo } from '@/lib/review-demo';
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
import { asUser } from '@/lib/server/db';
import { deleteOpportunity, getOpportunity, saveOpportunity } from '@/lib/server/opportunities';
import { commercialDashboard } from '@/lib/server/business-intelligence';
import { listWeeklyTargets, saveWeeklyTargets } from '@/lib/server/weekly-targets';
import { getAttentionSummary } from '@/lib/server/attention';
import { buildReport } from '@/lib/server/reports';
import { csvCell, STATUS_LABEL, type Notification } from '@/lib/domain';
import { processJobs, materializeReminders } from '@/lib/server/jobs';
import {
  createInvitation,
  listInvitations,
  changeInvitation,
  validateInvitation,
  activateInvitation,
} from '@/lib/server/invitations';
import {
  archiveTargets,
  changeOpportunityStage,
  commercialSummary,
  getPerformanceAlertSettings,
  listTargets,
  listPerformanceAlerts,
  reactivatePerformanceAlert,
  releasePerformanceAlert,
  saveTarget,
  savePerformanceAlertSettings,
  targetHistory,
} from '@/lib/server/commercial';
import {
  MAX_PROFILE_PHOTO_BYTES,
  profilePhotoResponse,
  removeProfilePhoto,
  saveProfilePhoto,
} from '@/lib/server/profile-photo';
export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
type Context = { params: Promise<{ path: string[] }> };
const notificationReadSchema = z
  .object({ id: z.uuid().optional() })
  .strict();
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
    async function photo() {
      const contentLength = Number(request.headers.get('content-length') || 0);
      if (contentLength > MAX_PROFILE_PHOTO_BYTES + 100_000)
        throw new HttpError(413, 'A foto deve ter no máximo 2 MB.');
      return (await request.formData()).get('photo');
    }
    let result: unknown;
    if (key === 'auth/demo' && method === 'POST') {
      const password = process.env.REVIEW_DEMO_PASSWORD;
      const admin = process.env.REVIEW_DEMO_ADMIN_EMAIL;
      const seller = process.env.REVIEW_DEMO_SELLER_EMAIL;
      if (!password || !admin || !seller || !isLocalReviewDemo())
        throw new HttpError(404, 'A demonstração está disponível somente no ambiente local de revisão.');
      const input = z.object({ role: z.enum(['ADMIN', 'VENDEDOR']) }).strict().parse(await body());
      result = await login({
        email: input.role === 'ADMIN' ? admin : seller,
        password,
        remember: false,
      });
    }
    else if (key === 'auth/login' && method === 'POST')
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
      if (path[0] === 'meus-leads') {
        if (method !== 'GET' || path.length !== 1 || url.search) {
          throw new HttpError(404, 'Recurso não encontrado.');
        }

        const view = await readSellerLeads(user);

        return Response.json(view, {
          headers: { 'Cache-Control': 'private, no-store' },
        });
      }
      if (path[0] === 'leads') {
        let leads: unknown;
        if (method === 'GET' && path.length === 2 && isLeadTab(path[1])) {
          leads = await readLeadView(user, path[1], url.searchParams);
        } else if (method === 'GET' && path[1] === 'historico' && path.length === 3) {
          leads = await readLeadHistoryDetail(user, path[2], url.searchParams);
        } else if (method === 'GET' && path[1] === 'demandas' && path.length === 3) {
          leads = await readLeadDetail(user, path[2], url.searchParams);
        } else if (
          method === 'POST' && path[1] === 'demandas' && path.length === 4 &&
          (path[3] === 'assumir' || path[3] === 'retornar') && !url.search
        ) {
          leads = await changeLeadClassification(user, path[2], path[3], await body());
        } else throw new HttpError(404, 'Recurso não encontrado.');
        return Response.json(leads, { headers: { 'Cache-Control': 'private, no-store' } });
      }
      if (path[0] === 'technical' && path.length === 2 && method === 'GET' && isTechnicalTab(path[1])) {
        const view = await readTechnicalView(user, path[1], url.searchParams);
        return Response.json(view, { headers: { 'Cache-Control': 'private, no-store' } });
      }
      if (method === 'GET' && path[0] === 'access' && path.length === 2) {
        const section = specialSection(path[1]);
        if (!section) throw new HttpError(404, 'Recurso não encontrado.');
        const granted = await requireSpecialCapability(user, section.capability);
        return Response.json(
          {
            status: 'disponivel',
            ...(section.capability === 'leads:read' && {
              canManageOwnLead: granted.includes('leads:self-service'),
            }),
          },
          { headers: { 'Cache-Control': 'private, no-store' } },
        );
      }
      if (key === 'auth/me' && method === 'GET') result = user;
      else if (key === 'attention' && method === 'GET') result = await getAttentionSummary(user);
      else if (
        path[0] === 'profile-photo' &&
        path.length === 2 &&
        method === 'GET'
      )
        return await profilePhotoResponse(user, path[1]);
      else if (key === 'profile-photo' && method === 'PUT')
        result = await saveProfilePhoto(user, await photo());
      else if (key === 'profile-photo' && method === 'DELETE')
        result = await removeProfilePhoto(user);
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
      else if (key === 'opportunities' && method === 'POST')
        result = await saveOpportunity(user, await body());
      else if (path[0] === 'opportunities' && path.length === 2 && method === 'GET')
        result = await getOpportunity(user, path[1]);
      else if (path[0] === 'opportunities' && path.length === 2 && method === 'PUT')
        result = await saveOpportunity(user, await body(), path[1]);
      else if (path[0] === 'opportunities' && path.length === 2 && method === 'DELETE')
        result = await deleteOpportunity(user, path[1], await body());
      else if (key === 'targets/weekly' && method === 'GET')
         result = await listWeeklyTargets(
           user, url.searchParams.get('seller') || '', url.searchParams.get('week') || '',
         );
       else if (path[0] === 'targets' && path[1] === 'weekly' &&
                path.length === 3 && method === 'PUT')
         result = await saveWeeklyTargets(user, path[2], await body());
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
        path.length === 2 &&
        method === 'DELETE'
      )
        result = await archiveTargets(user, path[1], await body());
      else if (
        path[0] === 'targets' &&
        path[2] === 'history' &&
        path.length === 3 &&
        method === 'GET'
      )
        result = await targetHistory(user, path[1]);
      else if (key === 'performance-alerts/settings' && method === 'GET')
        result = await getPerformanceAlertSettings(user);
      else if (key === 'performance-alerts/settings' && method === 'PUT')
        result = await savePerformanceAlertSettings(user, await body());
      else if (key === 'performance-alerts' && method === 'GET')
        result = await listPerformanceAlerts(user, url.searchParams.get('seller'));
      else if (
        path[0] === 'performance-alerts' &&
        path[2] === 'reactivate' &&
        path.length === 3 &&
        method === 'POST'
      )
        result = await reactivatePerformanceAlert(user, path[1]);
      else if (
        path[0] === 'performance-alerts' &&
        path.length === 2 &&
        method === 'DELETE'
      )
        result = await releasePerformanceAlert(user, path[1]);
      else if (key === 'commercial/dashboard' && method === 'GET')
        result = await commercialDashboard(user, url.searchParams);
      else if (key === 'commercial/report' && method === 'GET')
        result = await commercialSummary(user, url.searchParams);
      else if ((key === 'reports/center' || key === 'reports/xlsx') && method === 'GET') {
        const report = await buildReport(user, url.searchParams);
        if (key === 'reports/xlsx') {
          const { makeReportWorkbook } = await import('@/lib/server/report-workbook');
          return new Response(await makeReportWorkbook(report), {
            headers: {
              'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
              'Content-Disposition': 'attachment; filename="master-relatorio.xlsx"',
              'Cache-Control': 'private, no-store',
            },
          });
        }
        const page = Number(url.searchParams.get('page') ?? 1);
        const table = Number(url.searchParams.get('table') ?? 0);
        if (!Number.isSafeInteger(page) || page < 1 || !Number.isSafeInteger(table) || table < 0 || table >= report.tables.length)
          throw new HttpError(400, 'Página ou tabela inválida.');
        result = previewPage(report, table, page);
      } else if (key === 'commercial/csv' && method === 'GET') {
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
        const input = notificationReadSchema.parse(await body());
        await asUser(user, (tx) =>
          tx.query(
            `UPDATE notifications SET read_at=now()
             WHERE read_at IS NULL AND ($1::uuid IS NULL OR id=$1)`,
            [input.id || null],
          ),
        );
        result = { ok: true };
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
        { status: error.status, headers: { 'Cache-Control': 'private, no-store' } },
      );
    if (error instanceof z.ZodError)
      return Response.json(
        {
          error: error.issues[0]?.message || 'Revise os dados informados.',
          fields: z.treeifyError(error),
        },
        { status: 400, headers: { 'Cache-Control': 'private, no-store' } },
      );
    if (error instanceof SyntaxError)
      return Response.json({ error: 'Solicitação inválida.' }, { status: 400, headers: { 'Cache-Control': 'private, no-store' } });
    if ((error as { constraint?: string }).constraint === 'last_active_admin')
      return Response.json(
        { error: 'O último ADMIN ativo deve ser preservado.' },
        { status: 400, headers: { 'Cache-Control': 'private, no-store' } },
      );
    if ((error as { code?: string }).code === '23505')
      return Response.json(
        { error: 'Este registro já existe. Confira o e-mail informado.' },
        { status: 409, headers: { 'Cache-Control': 'private, no-store' } },
      );
    console.error('API error', {
      name: error instanceof Error ? error.name : 'Unknown',
      code: (error as { code?: string }).code,
    });
    return Response.json(
      { error: 'Não foi possível concluir. Tente novamente.' },
      { status: 500, headers: { 'Cache-Control': 'private, no-store' } },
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
