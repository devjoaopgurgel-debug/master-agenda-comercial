import { scrypt,randomBytes,createHash,timingSafeEqual } from 'node:crypto';
const scryptAsync=(password:string,salt:string,length:number,options:{N:number;r:number;p:number;maxmem:number})=>new Promise<Buffer>((resolve,reject)=>scrypt(password,salt,length,options,(error,key)=>error?reject(error):resolve(key)));
export async function hashPassword(password:string){const salt=randomBytes(16).toString('hex');const hash=await scryptAsync(password,salt,64,{N:32768,r:8,p:1,maxmem:67108864}) as Buffer;return `scrypt:${salt}:${hash.toString('hex')}`;}
export async function verifyPassword(password:string,encoded:string){const [,salt,hash]=encoded.split(':');if(!salt||!hash)return false;const value=await scryptAsync(password,salt,64,{N:32768,r:8,p:1,maxmem:67108864}) as Buffer;const expected=Buffer.from(hash,'hex');return value.length===expected.length&&timingSafeEqual(value,expected);}
export const token=()=>randomBytes(32).toString('base64url');
export const digest=(value:string)=>createHash('sha256').update(value).digest('hex');
export class HttpError extends Error{constructor(public status:number,message:string,public details:Record<string,unknown>={}){super(message);}}
export function appOrigin(){return process.env.APP_URL||'http://127.0.0.1:3100';}
export function requireOrigin(request:Request){const origin=request.headers.get('origin');if(origin!==new URL(appOrigin()).origin)throw new HttpError(403,'Origem da solicitação não autorizada.');}
