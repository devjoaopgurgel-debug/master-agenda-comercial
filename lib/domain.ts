import { z } from 'zod';
export const CATEGORIES = ['Geral', 'Formatura', 'Batizado', 'Casamento', 'Corporativo', 'Aniversário'] as const;
export const TYPES = ['Visita', 'Reunião', 'Call', 'Tarefa', 'Outro'] as const;
export const STATUSES = ['PENDENTE', 'REALIZADA', 'NAO_REALIZADA', 'CANCELADA'] as const;
export type Status = typeof STATUSES[number];
export const STATUS_LABEL: Record<Status,string> = {PENDENTE:'Pendente',REALIZADA:'Realizada',NAO_REALIZADA:'Não realizada',CANCELADA:'Cancelada'};
export type Profile = {id:string;name:string;email:string;role:'ADMIN'|'VENDEDOR';active:boolean;demo:boolean;created_at?:string};
export type Appointment = {id:string;client:string;phone:string;category:typeof CATEGORIES[number];type:typeof TYPES[number];starts_at:string;ends_at:string;owner_id:string;owner_name:string;location:string;link:string;notes:string;reminder_minutes:number[];status:Status;reason:string;version:number;demo:boolean;created_at:string;updated_at:string;google_event_id?:string|null};
export type History = {id:string;actor_name:string;action:string;created_at:string;changes:Record<string,{before:unknown;after:unknown}>};
export type Notification = {id:string;title:string;body:string;read_at:string|null;created_at:string;appointment_id:string};
export const appointmentSchema = z.object({
 client:z.string().trim().min(2,'Informe o nome do cliente.').max(160),phone:z.string().trim().max(40).default(''),
 category:z.enum(CATEGORIES),type:z.enum(TYPES),starts_at:z.iso.datetime({offset:true}),ends_at:z.iso.datetime({offset:true}),
 owner_id:z.uuid(),location:z.string().trim().max(300).default(''),link:z.union([z.literal(''),z.url().max(1500).refine(v=>v.startsWith('https://'),'Use um link HTTPS.')]).default(''),
 notes:z.string().trim().max(5000).default(''),reminder_minutes:z.array(z.number().int().min(0).max(43200)).max(6).default([30]),
 status:z.enum(STATUSES).default('PENDENTE'),reason:z.string().trim().max(2000).default(''),override_conflict:z.boolean().default(false),version:z.number().int().positive().optional(),
}).superRefine((a,ctx)=>{
 if(new Date(a.ends_at)<=new Date(a.starts_at))ctx.addIssue({code:'custom',message:'O horário final deve ser posterior ao inicial.',path:['ends_at']});
 if(new Date(a.ends_at).getTime()-new Date(a.starts_at).getTime()>86400000)ctx.addIssue({code:'custom',message:'A duração máxima é de 24 horas.',path:['ends_at']});
 if(['NAO_REALIZADA','CANCELADA'].includes(a.status)&&!a.reason)ctx.addIssue({code:'custom',message:'Informe o motivo para continuar.',path:['reason']});
});
export const statusSchema=z.object({status:z.enum(STATUSES),reason:z.string().trim().max(2000).default(''),version:z.number().int().positive(),override_conflict:z.boolean().default(false)}).refine(v=>!['NAO_REALIZADA','CANCELADA'].includes(v.status)||!!v.reason,{message:'Informe o motivo para continuar.',path:['reason']});
export function dateKey(value:Date|string=new Date()){return new Intl.DateTimeFormat('en-CA',{timeZone:'America/Sao_Paulo',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date(value));}
export function timeLabel(value:string){return new Intl.DateTimeFormat('pt-BR',{timeZone:'America/Sao_Paulo',hour:'2-digit',minute:'2-digit'}).format(new Date(value));}
export function dayLabel(value:Date|string,options:Intl.DateTimeFormatOptions={day:'2-digit',month:'short'}){return new Intl.DateTimeFormat('pt-BR',{timeZone:'America/Sao_Paulo',...options}).format(new Date(typeof value==='string'&&value.length===10?`${value}T12:00:00-03:00`:value));}
export function addDays(key:string,days:number){const d=new Date(`${key}T12:00:00-03:00`);d.setUTCDate(d.getUTCDate()+days);return dateKey(d);}
export function weekStart(key:string){const day=new Date(`${key}T12:00:00-03:00`).getUTCDay();return addDays(key,-((day+6)%7));}
export function initials(name:string){return name.split(' ').slice(0,2).map(s=>s[0]).join('').toUpperCase();}
export function csvCell(value:unknown){let s=typeof value==='string'?value:typeof value==='number'||typeof value==='boolean'||typeof value==='bigint'?value.toString():value==null?'':JSON.stringify(value);if(/^[=+@\-\t\r]/.test(s))s="'"+s;return '"'+s.replaceAll('"','""')+'"';}
