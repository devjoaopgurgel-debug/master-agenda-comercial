'use client';
import Link from 'next/link';
import { AlertTriangle, CalendarCheck2, ArrowRight, CheckCircle2 } from 'lucide-react';
import { dayLabel, type Profile } from '@/lib/domain';
import type { AttentionSummary } from '@/lib/server/attention';

function weekLabel(week:AttentionSummary){
  return `${dayLabel(week.week_start,{day:'2-digit',month:'2-digit'})} a ${dayLabel(week.week_end,{day:'2-digit',month:'2-digit'})}`;
}

/**
 * Painel de atenção persistente no início e na central do sino.
 * Uma negociação aparece como "parada" apenas por 7 dias sem atualização,
 * não como previsão automática de perda.
 */
export function AttentionCenter({summary,user,compact=false}:{
  summary:AttentionSummary|null;
  user:Profile;
  compact?:boolean;
}){
  if(!summary)return null;
  const isAdmin=user.role==='ADMIN';
  const weeklyNeedsAttention=isAdmin
    ? summary.sellers_without_agenda>0
    : summary.weekly_appointments===0;
  return (
    <section className={`attention-center ${compact?'attention-compact':''}`} aria-label="Atenções da sua agenda e do Funil">
      {!compact&&<header className="attention-center-heading">
        <div>
          <span>PRIORIDADES</span>
          <h2>O que precisa da sua atenção</h2>
        </div>
        <small>Atualizado ao acessar o sistema</small>
      </header>}
      <div className="attention-items">
        <article className={summary.at_risk_total>0?'attention-item attention-risk':'attention-item'}>
          <span className="attention-item-icon">
            {summary.at_risk_total>0?<AlertTriangle size={18}/>:<CheckCircle2 size={18}/>}
          </span>
          <div>
            <strong>{summary.at_risk_total>0
              ? `${summary.at_risk_total} oportunidade${summary.at_risk_total===1?'':'s'} sem movimentação`
              : 'Negociações acompanhadas'}</strong>
            <p>{summary.at_risk_total>0
              ? `Há oportunidades abertas sem atualização há 7 dias ou mais. Confira as próximas ações.`
              : 'Nenhuma negociação parada há 7 dias foi encontrada.'}</p>
            {summary.opportunities.length>0&&
              <small>{summary.opportunities.slice(0,2).map(o=>o.client).join(' · ')}
                {summary.at_risk_total>2?' e outras':''}</small>}
          </div>
          <Link href="/funil" className="attention-action">
            Ver Funil <ArrowRight size={14}/>
          </Link>
        </article>
        <article className={weeklyNeedsAttention?'attention-item attention-weekly':'attention-item'}>
          <span className="attention-item-icon"><CalendarCheck2 size={18}/></span>
          <div>
            <strong>{isAdmin
              ? summary.sellers_without_agenda>0
                ? `${summary.sellers_without_agenda} vendedor${summary.sellers_without_agenda===1?'':'es'} sem agenda na semana`
                : 'Agenda semanal da equipe'
              : summary.weekly_appointments===0
                ? 'Complete sua agenda da semana'
                : 'Revise sua agenda da semana'}</strong>
            <p>{isAdmin
              ? `Semana de ${weekLabel(summary)}. ${weeklyNeedsAttention?'Confira quem ainda não tem compromissos marcados.':'Toda a equipe tem ao menos um compromisso cadastrado.'}`
              : `Semana de ${weekLabel(summary)} · ${summary.weekly_appointments} compromisso${summary.weekly_appointments===1?'':'s'} marcado${summary.weekly_appointments===1?'':'s'}. Confira seu planejamento.`}</p>
            {isAdmin&&summary.sellers_without_agenda_names.length>0&&
              <small>{summary.sellers_without_agenda_names.join(' · ')}</small>}
          </div>
          <Link href="/agenda" className="attention-action">
            Abrir Agenda <ArrowRight size={14}/>
          </Link>
        </article>
      </div>
      {!compact&&<p className="attention-center-note">
        Avisos internos, sem WhatsApp. Uma oportunidade em atenção não significa venda perdida.
      </p>}
    </section>
  );
}
