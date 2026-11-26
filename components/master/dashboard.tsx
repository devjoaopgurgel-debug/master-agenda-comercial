'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowUpRight, CalendarDays, CheckCircle2, Clock3, Plus, Target, ChevronRight } from 'lucide-react';
import { type Appointment, type CommercialSummary, type MonthlyTargetProgress, type Profile, AREAS, AREA_LABEL, dateKey, weekStart, addDays, dayLabel, timeLabel, appointmentEndLabel, formatCurrency } from '@/lib/domain';
import { QuickStatus } from './quick-status';
import { api, StatusBadge, typeIcons } from './shared';
import { AttentionCenter } from './attention-center';
import type { AttentionSummary } from '@/lib/server/attention';

function HomeGoals({ isAdmin, today }: { isAdmin: boolean; today: string }) {
  const period = today.slice(0, 7);
  const [progress, setProgress] = useState<MonthlyTargetProgress | null>(null);
  useEffect(() => {
    if (isAdmin) return;
    const controller = new AbortController();
    const [year, month] = period.split('-');
    const query = new URLSearchParams({ mode: 'month', year, month, group: 'GERAL' });
    api<CommercialSummary>(`/api/commercial/report?${query}`, { signal: controller.signal })
      .then(report => { if (!controller.signal.aborted) setProgress(report.monthly_targets); })
      .catch(() => { if (!controller.signal.aborted) setProgress(null); });
    return () => controller.abort();
  }, [isAdmin, period]);

  const target = progress?.total_revenue_target ?? 0;
  const realized = progress?.total_revenue_realized ?? 0;
  const percent = target > 0 ? realized / target * 100 : null;
  return (
    <Link className="hub-goals-link" href={isAdmin ? '/acompanhamento' : '/relatorio-vendas'}>
      <span className="hub-event-icon"><Target size={21} /></span>
      <div>
        <strong>{isAdmin ? 'Metas da equipe' : 'Minhas metas'}</strong>
        {!isAdmin && progress ? (
          <small>{progress.revenue_target_defined && percent !== null
            ? `${formatCurrency(realized)} de ${formatCurrency(target)} no mês`
            : 'Nenhuma meta de faturamento neste mês'}</small>
        ) : <small>Acompanhar resultados comerciais</small>}
        {percent !== null && progress?.revenue_target_defined && <>
          <div className="hub-progress" aria-hidden="true"><i style={{ width: Math.min(percent, 100) + '%' }} /></div>
          <small>{Math.round(percent)}% · {percent >= 100 ? 'Meta atingida' : `Faltam ${formatCurrency(target - realized)}`}</small>
        </>}
      </div>
      <ChevronRight size={18} />
    </Link>
  );
}

export function Dashboard({appointments,user,attention,onOpen,onCreate}:{
  appointments:Appointment[];user:Profile;attention:AttentionSummary|null;
  onOpen:(a:Appointment)=>void;onCreate:()=>void;
}){
  const [view,setView]=useState<'today'|'upcoming'>('today');
  const today=dateKey(),start=weekStart(today),end=addDays(start,7);
  const sorted=[...appointments].sort((a,b)=>a.starts_at.localeCompare(b.starts_at));
  const day=sorted.filter(a=>dateKey(a.starts_at)===today);
  const week=sorted.filter(a=>dateKey(a.starts_at)>=start&&dateKey(a.starts_at)<end);
  const pending=week.filter(a=>a.status==='PENDENTE');
  const done=week.filter(a=>a.status==='REALIZADA');
  const upcoming=sorted.filter(a=>a.status==='PENDENTE'&&new Date(a.ends_at)>new Date());
  const rate=week.length?Math.round(done.length/week.length*100):0;
  const display=view==='today'?day:upcoming;
  const isAdmin=user.role==='ADMIN';
  const areaTotals=AREAS.map(area=>({label:AREA_LABEL[area],count:week.filter(a=>a.category===AREA_LABEL[area]).length}));
  const sellerTotals=[...new Map(week.map(a=>[a.owner_id,a.owner_name])).entries()].map(([id,name])=>({id,name,count:week.filter(a=>a.owner_id===id).length})).sort((a,b)=>b.count-a.count);
  return <div className="day-hub">
    <section className="day-overview" aria-label="Resumo da agenda">
      <div className="day-overview-main"><span className="day-overview-icon"><CalendarDays size={21}/></span><div>
        <span>HOJE · {dayLabel(today,{weekday:'long',day:'numeric',month:'short'})}</span>
        <strong>{day.length} {day.length===1?'compromisso':'compromissos'}</strong>
        <p>{day.filter(a=>a.status==='PENDENTE').length} pendentes para hoje</p>
      </div><Link href="/agenda" aria-label="Abrir agenda"><ArrowUpRight size={20}/></Link></div>
      <div className="day-overview-stat"><span><Clock3 size={15}/> Esta semana</span><strong>{week.length}</strong><small>Compromissos</small></div>
      <div className="day-overview-stat"><span><CheckCircle2 size={15}/> Realizados</span><strong>{done.length}<small> / {week.length}</small></strong><small>{rate}% concluídos</small></div>
    </section>
    <div className="day-hub-grid">
      <section className="hub-panel hub-schedule">
        <header className="hub-panel-heading"><div><h2>{isAdmin?'Agenda da equipe':'Minha agenda'}</h2><p>Seus próximos passos, em ordem de horário.</p></div><button type="button" className="secondary" onClick={onCreate}><Plus size={16}/> Agendar</button></header>
        <div className="hub-tabs" aria-label="Período da agenda">
          <button type="button" aria-pressed={view==='today'} onClick={()=>setView('today')}>Hoje <span>{day.length}</span></button>
          <button type="button" aria-pressed={view==='upcoming'} onClick={()=>setView('upcoming')}>Próximos <span>{upcoming.length}</span></button>
        </div>
        {display.length?<div className="hub-schedule-list">{display.slice(0,8).map(a=>{
          const Icon=typeIcons[a.type];
          return <div className="hub-appointment-row" key={a.id}><button type="button" className="hub-appointment" onClick={()=>onOpen(a)}>
            <div className="hub-time"><strong>{timeLabel(a.starts_at)}</strong><small>{view==='upcoming'?dayLabel(a.starts_at,{day:'2-digit',month:'2-digit'}):appointmentEndLabel(a)}</small></div>
            <span className="hub-event-icon"><Icon size={18}/></span>
            <div className="hub-appointment-info"><strong>{a.client}</strong><small>{a.type} · {a.category}{isAdmin?' · '+a.owner_name:''}</small>{a.location&&<small>{a.location}</small>}</div>
            <StatusBadge status={a.status}/><ChevronRight className="hub-chevron" size={16}/>
          </button><QuickStatus appointment={a}/></div>;
        })}</div>:<div className="hub-empty"><span><CalendarDays size={25}/></span><h3>{view==='today'?'Nenhum compromisso hoje':'Nenhum compromisso futuro pendente'}</h3><p>Organize o próximo contato ou atendimento.</p><button type="button" className="secondary" onClick={onCreate}><Plus size={16}/> Criar compromisso</button></div>}
        <Link className="hub-panel-link" href="/agenda">Ver agenda completa <ArrowUpRight size={15}/></Link>
      </section>
      <aside className="hub-right">
        <AttentionCenter summary={attention} user={user}/>
        <section className="hub-panel hub-week">
          <header className="hub-panel-heading"><div><h2>Minha semana{isAdmin?' · equipe':''}</h2><p>{dayLabel(start,{day:'2-digit',month:'2-digit'})} – {dayLabel(addDays(end,-1),{day:'2-digit',month:'2-digit'})}</p></div><span className="hub-week-percent">{rate}%</span></header>
          <div className="hub-progress" aria-label={rate+'% dos compromissos realizados'}><i style={{width:rate+'%'}}/></div>
          <div className="hub-week-count"><span>{done.length} realizados</span><span>{pending.length} pendentes</span></div>
          <div className="hub-week-days">{Array.from({length:7},(_,i)=>{const date=addDays(start,i),count=week.filter(a=>dateKey(a.starts_at)===date).length;return <div key={date} className={date===today?'current':''}><small>{['Seg','Ter','Qua','Qui','Sex','Sáb','Dom'][i]}</small><strong>{Number(date.slice(-2))}</strong><span>{count}</span></div>})}</div>
          <Link className="hub-panel-link" href="/agenda">Planejar semana <ChevronRight size={15}/></Link>
        </section>
        <HomeGoals isAdmin={isAdmin} today={today} />
      </aside>
    </div>
    <details className="hub-panel hub-detail"><summary>Detalhes das atividades da semana</summary><div className="hub-detail-grid">
      <section><h3>Por tipo</h3>{['Visita','Reunião','Call','Tarefa','Outro'].map(type=><div key={type}><span>{type}</span><strong>{week.filter(a=>a.type===type).length}</strong></div>)}</section>
      <section><h3>Situação</h3><div><span>Realizados</span><strong>{done.length}</strong></div><div><span>Pendentes</span><strong>{pending.length}</strong></div><div><span>Não realizados</span><strong>{week.filter(a=>a.status==='NAO_REALIZADA').length}</strong></div><div><span>Cancelados</span><strong>{week.filter(a=>a.status==='CANCELADA').length}</strong></div></section>
      {isAdmin&&<><section><h3>Por área</h3>{areaTotals.map(a=><div key={a.label}><span>{a.label}</span><strong>{a.count}</strong></div>)}</section><section><h3>Por responsável</h3>{sellerTotals.map(a=><div key={a.id}><span>{a.name}</span><strong>{a.count}</strong></div>)}{!sellerTotals.length&&<p>Nenhum compromisso nesta semana.</p>}</section></>}
    </div></details>
  </div>;
}
