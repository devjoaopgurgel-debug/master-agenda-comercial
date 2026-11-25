import { landingFor } from '@/lib/domain';
import { redirect, notFound } from 'next/navigation';
import { sessionUser } from '@/lib/server/auth';
import { Workspace } from '@/components/master/workspace';
export const dynamic = 'force-dynamic';
export default async function Section({
  params,
}: {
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
  if (section === 'inicio' && user.role === 'ADMIN') redirect(landingFor(user));
  if (section === 'configuracoes' && user.role === 'ADMIN')
    redirect(landingFor(user));
  return <Workspace user={user} section={section} />;
}
