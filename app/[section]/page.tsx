import { landingFor } from '@/lib/domain';
import { redirect, notFound } from 'next/navigation';
import { sessionUser } from '@/lib/server/auth';
import { Workspace } from '@/components/master/workspace';
import { getSpecialCapabilities, specialSection } from '@/lib/server/special-access';
import { TechnicalSettings } from '@/components/master/technical-settings';
import { isTechnicalTab, technicalTabs } from '@/lib/technical-settings';
import { LeadCenter } from '@/components/master/lead-center';
import { SellerLeads } from '@/components/master/seller-leads';
import { isLeadTab } from '@/lib/commercial-leads';
export const dynamic = 'force-dynamic';
export default async function Section({
  params, searchParams,
}: {
  searchParams: Promise<{view?:string; aba?: string | string[]}>;
  params: Promise<{ section: string }>;
}) {
  const { section } = await params;
  const restricted = specialSection(section);
  if (
    !restricted && ![
      'painel',
      'inicio',
      'convites',
      'agenda',
      'acompanhamento',
      'funil',
      'meus-leads',
      'vendas',
      'relatorio-vendas',
      'central-relatorios',
      'equipe',
      'configuracoes',
    ].includes(section)
  )
    notFound();
  const user = await sessionUser();
  if (!user) redirect('/');
  const capabilities = await getSpecialCapabilities(user);
  const technicalMenu = capabilities.includes('technical:settings');
  const leadsMenu = capabilities.includes('leads:read');
  if (section === 'meus-leads') {
    if (user.role !== 'VENDEDOR') notFound();

    return (
      <Workspace user={user} section={section}>
        <SellerLeads />
      </Workspace>
    );
  }

  if (restricted) {
    if (!capabilities.includes(restricted.capability)) notFound();
    if (section === 'configuracoes-tecnicas') {
      const tab = (await searchParams).aba ?? 'visao-geral';
      if (typeof tab !== 'string' || !isTechnicalTab(tab) ||
          !capabilities.includes(technicalTabs[tab].capability)) notFound();
      return <Workspace user={user} section={section} technicalMenu={technicalMenu} leadsMenu={leadsMenu}>
        <TechnicalSettings tab={tab} />
      </Workspace>;
    }
    const tab = (await searchParams).aba ?? 'visao-geral';
    if (typeof tab !== 'string' || !isLeadTab(tab)) notFound();
    return <Workspace user={user} section={section} technicalMenu={technicalMenu} leadsMenu={leadsMenu}>
      <LeadCenter tab={tab} />
    </Workspace>;
  }
  if (
    ['equipe', 'convites', 'acompanhamento', 'painel'].includes(section) &&
    user.role !== 'ADMIN'
  )
    redirect(landingFor(user));
  if (section === 'central-relatorios') redirect('/agenda');
  if (section === 'relatorio-vendas' && user.role==='ADMIN') redirect('/vendas?view=results');
  if (section === 'inicio' && user.role === 'ADMIN') redirect(landingFor(user));
  if (section === 'configuracoes' && user.role === 'ADMIN')
    redirect(landingFor(user));
  return <Workspace user={user} section={section} technicalMenu={technicalMenu} leadsMenu={leadsMenu} initialSalesView={section==='vendas' && user.role==='ADMIN' && (await searchParams).view==='results' ? 'results':'records'} />;
}
