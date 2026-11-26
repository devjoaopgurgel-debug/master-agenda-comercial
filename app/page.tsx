import { landingFor } from '@/lib/domain';
import { Login } from '@/components/master/login';
import { sessionUser } from '@/lib/server/auth';
import { isLocalReviewDemo } from '@/lib/review-demo';
import { redirect } from 'next/navigation';
export const dynamic = 'force-dynamic';
export default async function Home() {
  const user = await sessionUser();
  if (user) redirect(landingFor(user));
  return <Login reviewDemo={isLocalReviewDemo()} />;
}
