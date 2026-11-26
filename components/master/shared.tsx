'use client';
import { QuickStatus } from './quick-status';
import { CalendarDays,MapPin,Video,Users,CheckSquare,MoreHorizontal,ArrowUpRight } from 'lucide-react';
import { Select,SelectTrigger,SelectValue,SelectContent,SelectItem } from '@/components/ui/select';
import { STATUS_LABEL,type Status,type Appointment,timeLabel,dayLabel,appointmentEndLabel } from '@/lib/domain';
export function StatusBadge({status}:{status:Status}){return <span className={`status-badge status-${status}`}><i/>{STATUS_LABEL[status]}</span>;}
export const typeIcons={Visita:MapPin,Reunião:Users,Call:Video,Tarefa:CheckSquare,Outro:MoreHorizontal};
export function Picker({label,value,onChange,options,className='',placeholder}:{label:string;value:string;onChange:(value:string)=>void;options:{value:string;label:string}[];className?:string;placeholder?:string}){return <Select value={value} onValueChange={v=>{if(v!==null)onChange(v as string);}} items={options}><SelectTrigger aria-label={label} className={`master-select ${className}`}><SelectValue placeholder={placeholder||label}>{options.find(o=>o.value===value)?.label||placeholder||label}</SelectValue></SelectTrigger><SelectContent alignItemWithTrigger={false}>{options.map(o=><SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}</SelectContent></Select>;}
export function Empty({title='Nenhum compromisso por aqui.',description='Experimente outro período ou crie um novo compromisso.',action}:{title?:string;description?:string;action?:()=>void}){return <div className="empty-state"><CalendarDays size={28} strokeWidth={1.2}/><h3>{title}</h3><p>{description}</p>{action&&<button className="secondary" onClick={action}>Novo compromisso <ArrowUpRight size={15}/></button>}</div>;}
export function AppointmentCard({appointment:a,onOpen,compact=false,showDate=false}:{appointment:Appointment;onOpen:(a:Appointment)=>void;compact?:boolean;showDate?:boolean}){const Icon=typeIcons[a.type];
  return <article className={`agenda-entry ${compact?'agenda-compact':''}`}>
    <button className="agenda-entry-detail" type="button" onClick={()=>onOpen(a)} title={a.client}>
      <span className="agenda-entry-heading"><span className="agenda-entry-time">{showDate && dayLabel(a.starts_at)+' · '}{timeLabel(a.starts_at)} – {appointmentEndLabel(a)}</span><StatusBadge status={a.status}/></span>
      <strong>{a.client}</strong><span className="agenda-entry-meta"><Icon size={13}/>{a.type}<span title={a.owner_name}> · {a.owner_name}</span></span>
    </button><div className="agenda-entry-status"><QuickStatus appointment={a}/></div>
  </article>;
}

export { api } from './api';
