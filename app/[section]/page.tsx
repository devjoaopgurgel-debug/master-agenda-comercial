import { landingFor } from '@/lib/domain';
import { redirect, notFound } from 'next/navigation';
import { sessionUser } from '@/lib/server/auth';
import { Workspace } from '@/components/master/workspace';
export const dynamic = 'force-dynamic';
export default async function Section({
  params, searchParams,
}: {
  searchParams: Promise<{view?:string}>;
  params: Promise<{ section: string }>;
}) {
  const { section } = await params;
  if (
    ![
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
