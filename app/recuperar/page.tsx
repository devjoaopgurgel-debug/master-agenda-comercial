import { PasswordReset } from '@/components/master/password-reset';
export default async function Recovery({searchParams}:{searchParams:Promise<{token?:string}>}){return <PasswordReset token={(await searchParams).token||''}/>;}
