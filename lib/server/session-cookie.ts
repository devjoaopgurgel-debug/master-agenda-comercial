import { cookies } from 'next/headers';

export const COOKIE = 'master_session';

export async function readSessionToken() {
  return (await cookies()).get(COOKIE)?.value;
}
