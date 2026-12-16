import { landingFor } from '@/lib/domain';
import { redirect, notFound } from 'next/navigation';
import { sessionUser } from '@/lib/server/auth';
import { Workspace } from '@/components/master/workspace';
import Link from 'next/link';
import { getSpecialCapabilities, specialSection } from '@/lib/server/special-access';
export const dynamic = 'force-dynamic';
export default async function Section({
  params, searchParams,
}: {
  searchParams: Promise<{view?:string}>;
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
  if (restricted) {
    const capabilities = await getSpecialCapabilities(user);
    if (!capabilities.includes(restricted.capability)) notFound();
    return (
      <main className="workspace-main">
        <div className="page-heading"><h1>{restricted.title}</h1></div>
        <div className="panel">
          <div className="empty-state">
            <p>Módulo em preparação. Apenas o controle de acesso está disponível nesta etapa.</p>
            <Link className="secondary" href={landingFor(user)}>Voltar ao início</Link>
          </div>
        </div>
      </main>
    );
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
  return <Workspace user={user} section={section} initialSalesView={section==='vendas' && user.role==='ADMIN' && (await searchParams).view==='results' ? 'results':'records'} />;
}
