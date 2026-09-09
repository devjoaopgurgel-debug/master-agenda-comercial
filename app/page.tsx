import { Login } from '@/components/master/login';
import { sessionUser } from '@/lib/server/auth';
import { redirect } from 'next/navigation';
export const dynamic='force-dynamic';
export default async function Home() { if(await sessionUser())redirect('/painel');return <Login demo={process.env.DEMO_MODE==='true'}/>; }
