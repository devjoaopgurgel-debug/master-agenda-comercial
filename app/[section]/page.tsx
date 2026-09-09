import { redirect,notFound } from 'next/navigation';
import { sessionUser } from '@/lib/server/auth';
import { Workspace } from '@/components/master/workspace';
export const dynamic='force-dynamic';
export default async function Section({params}:{params:Promise<{section:string}>}){const {section}=await params;if(!['painel','agenda','quadro','equipe','relatorios','configuracoes'].includes(section))notFound();const user=await sessionUser();if(!user)redirect('/');if(section==='equipe'&&user.role!=='ADMIN')redirect('/painel');return <Workspace user={user} section={section}/>;}
