'use client';
import { ContextHelp } from './context-help';
import './commercial-dashboard.css';
import { useEffect, useState } from 'react';
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Legend, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { ArrowUpRight, CalendarDays, ChartNoAxesCombined, LoaderCircle, Target, TrendingUp } from 'lucide-react';
import { AREA_LABEL, CATEGORIES, OPPORTUNITY_STAGES, OPPORTUNITY_STAGE_LABEL, dateKey, formatCurrency, profileAreas, type Profile } from '@/lib/domain';
import type { CommercialDashboardData } from '@/lib/server/business-intelligence';
import { api, Picker } from './shared';

function rangeFor(preset:string) {
  const today=dateKey();const d=new Date(`${today}T12:00:00-03:00`);let from=today;let to=today;
  if(preset==='week'){const day=d.getUTCDay()||7;d.setUTCDate(d.getUTCDate()-day+1);from=dateKey(d);d.setUTCDate(d.getUTCDate()+6);to=dateKey(d);}
  if(preset==='month'){from=`${today.slice(0,7)}-01`;d.setUTCMonth(d.getUTCMonth()+1,0);to=dateKey(d);}
  if(preset==='quarter'){d.setUTCMonth(Math.floor(d.getUTCMonth()/3)*3,1);from=dateKey(d);d.setUTCMonth(d.getUTCMonth()+3,0);to=dateKey(d);}
  if(preset==='year'){from=`${today.slice(0,4)}-01-01`;to=`${today.slice(0,4)}-12-31`;}
  return {from,to};
}

export function CommercialDashboard({user,team,onOpen}: {user:Profile;team:Profile[];onOpen:(id:string)=>void}) {
  const [preset,setPreset]=useState('month');
  const [view,setView]=useState<'results'|'pipeline'|'activity'>('results');
  const [advanced,setAdvanced]=useState(false);
  const [range,setRange]=useState(()=>rangeFor('month'));
  const [scope,setScope]=useState('team');
  const [owner,setOwner]=useState('');
  const [category,setCategory]=useState('');
  const [stage,setStage]=useState('');
  const [status,setStatus]=useState('');
  const [data,setData]=useState<CommercialDashboardData|null>(null);
  const [loading,setLoading]=useState(true);
  const [error,setError]=useState('');
  const [revision,setRevision]=useState(0);
  useEffect(()=>{
    const abort=new AbortController();let current=true;
    queueMicrotask(()=>{if(current){setLoading(true);setError('');}});
    const params=new URLSearchParams({...range,scope});
    if(owner&&scope==='team'&&user.role==='ADMIN')params.set('owner',owner);
    if(category)params.set('category',category);
    if(stage)params.set('stage',stage);
    if(status)params.set('status',status);
    api<CommercialDashboardData>(`/api/commercial/dashboard?${params}`,{signal:abort.signal})
      .then(value=>{if(current)setData(value);})
      .catch(e=>{if(current){setError(e.message);setData(null);}})
      .finally(()=>{if(current)setLoading(false);});
    return ()=>{current=false;abort.abort();};
  },[range,scope,owner,category,stage,status,user.role,revision]);
  const areas=user.role==='ADMIN'?CATEGORIES:profileAreas(user).map(a=>AREA_LABEL[a]);
  const t=data?.totals;
  return <div className="bi-dashboard" aria-busy={loading}>
    <section className="bi-hero">
      <div><span className="bi-eyebrow">MASTER · INTELIGÊNCIA COMERCIAL</span>
        <h2>{user.role==='ADMIN'&&scope==='team'?'Seu comercial, em perspectiva.':'Seu próximo resultado começa aqui.'}</h2>
        <p>Negociações, metas e atividades em uma visão conectada.</p></div>
      {user.role==='ADMIN'&&<nav className="bi-scope" aria-label="Visão do dashboard">
        <button aria-pressed={scope==='team'} onClick={()=>setScope('team')}>Visão geral</button>
        <button aria-pressed={scope==='personal'} onClick={()=>setScope('personal')}>Meu desempenho</button>
      </nav>}
    </section>
    <div className="v4-report-nav"><div className="v4-view-switch" aria-label="Análise comercial">
      <button type="button" aria-pressed={view==='results'} onClick={()=>setView('results')}>Resultados</button>
      <button type="button" aria-pressed={view==='pipeline'} onClick={()=>setView('pipeline')}>Negociações</button>
      <button type="button" aria-pressed={view==='activity'} onClick={()=>setView('activity')}>Atividades</button>
    </div><button className="secondary" type="button" aria-expanded={advanced} onClick={()=>setAdvanced(v=>!v)}>{advanced?'Ocultar filtros':'Mais filtros'}{(status||stage)?' · ativos':''}</button></div>
    <section className="bi-filters" aria-label="Filtros do dashboard comercial">
      <div className="filter-control"><span className="studio-heading-with-help">Período <ContextHelp title="Datas dos indicadores">Criação usa o cadastro da oportunidade. Ganhos e perdas usam a data de fechamento. Atividades usam a data de início.</ContextHelp></span><Picker label="Período do dashboard" value={preset}
        onChange={value=>{setPreset(value);if(value!=='custom')setRange(rangeFor(value));}}
        options={[['today','Hoje'],['week','Semana'],['month','Mês'],['quarter','Trimestre'],['year','Ano'],['custom','Personalizado']].map(([value,label])=>({value,label}))}/></div>
      {preset==='custom'&&<><label>Data inicial<input type="date" value={range.from} max={range.to} onChange={e=>setRange(r=>({...r,from:e.target.value}))}/></label>
        <label>Data final<input type="date" value={range.to} min={range.from} onChange={e=>setRange(r=>({...r,to:e.target.value}))}/></label></>}
      {user.role==='ADMIN'&&scope==='team'&&<div className="filter-control"><span>Responsável</span><Picker label="Responsável no dashboard" value={owner} onChange={setOwner}
        options={[{value:'',label:'Toda a equipe'},...team.filter(p=>p.active).map(p=>({value:p.id,label:p.name}))]}/></div>}
      <div className="filter-control"><span>Área comercial</span><Picker label="Área no dashboard" value={category} onChange={setCategory}
        options={[{value:'',label:'Todas as áreas'},...areas.map(a=>({value:a,label:a}))]}/></div>
      {advanced&&<>
      <div className="filter-control"><span>Situação comercial</span><Picker label="Situação no dashboard" value={status} onChange={setStatus}
        options={[{value:'',label:'Todas'}, {value:'OPEN',label:'Abertas'},{value:'WON',label:'Ganhas'},{value:'LOST',label:'Perdidas'}]}/></div>
      <div className="filter-control"><span>Etapa</span><Picker label="Etapa no dashboard" value={stage} onChange={setStage}
        options={[{value:'',label:'Todas as etapas'},...OPPORTUNITY_STAGES.map(s=>({value:s,label:OPPORTUNITY_STAGE_LABEL[s]}))]}/></div>
      </>}
    </section>
    <div className="bi-period-note"><span>{range.from.split('-').reverse().join('/')} — {range.to.split('-').reverse().join('/')}</span>
      {loading?<span><LoaderCircle size={14} className="spin"/> Atualizando indicadores…</span>:<span>Dados do sistema · horário de Brasília</span>}</div>
    {error&&<div className="alert error" role="alert">{error} <button onClick={()=>setRevision(r=>r+1)}>Tentar novamente</button></div>}
    {!data&&loading&&<div className="loading-state"><LoaderCircle className="spin"/> Preparando a visão comercial…</div>}
    {data&&t&&<div className={loading?'bi-results is-refreshing':'bi-results'}>
      <section className="bi-kpis" aria-label="Indicadores comerciais">
        <Kpi label="Oportunidades criadas" value={String(t.created)} help="Pela data de criação" icon={ChartNoAxesCombined}/>
        <Kpi label="Negociações abertas" value={String(t.open)} help="Da safra criada no período" icon={TrendingUp}/>
        <Kpi label="Negócios ganhos" value={String(t.won)} help={`${t.lost} perdidos · por fechamento`} icon={ArrowUpRight}/>
        <Kpi label="Conversão dos fechados" value={t.conversion===null?'—':`${t.conversion.toLocaleString('pt-BR',{maximumFractionDigits:1})}%`} help="Ganhos ÷ ganhos e perdas" icon={Target}/>
      </section>
      <section className="bi-value-band"><div><span>Valor dos negócios ganhos</span><strong>{formatCurrency(t.won_value)}</strong><small>Valor comercial; não representa recebimento financeiro.</small></div>
        <div><span>Em negociação</span><strong>{formatCurrency(t.pipeline_value)}</strong><small>Valor previsto das oportunidades abertas na safra.</small></div>
        <div><span>Atividades no período</span><strong>{t.activities}</strong><small>Visitas, reuniões e demais compromissos.</small></div></section>
      <section className="bi-charts">
        {view==='results'&&<>
        <Chart title="Evolução comercial" description="Criações e ganhos por mês — cada série usa a própria data." className="bi-chart-wide">
          <ResponsiveContainer width="100%" height={270}><AreaChart data={data.timeline} margin={{top:12,right:15,left:-20,bottom:0}}>
            <CartesianGrid strokeDasharray="3 3" vertical={false}/><XAxis dataKey="month" tick={{fontSize:11}}/><YAxis allowDecimals={false} tick={{fontSize:11}}/><Tooltip/><Legend/>
            <Area name="Criadas" dataKey="created" stroke="var(--studio-chart-neutral)" fill="var(--studio-chart-fill)" fillOpacity={0.65}/>
            <Area name="Ganhas" dataKey="won" stroke="var(--studio-success)" fill="var(--studio-accent)" fillOpacity={0.4}/>
          </AreaChart></ResponsiveContainer>
          <details><summary>Ver dados da evolução</summary><DataTable headers={['Mês','Criadas','Ganhas','Atividades']} rows={data.timeline.map(r=>[r.month,r.created,r.won,r.activities])}/></details>
        </Chart>
        <Chart title="Meta × negócios ganhos" description="Meta mensal proporcional ao período; realizado comercial, sem adesões.">
          {t.target===null?<div className="bi-empty"><Target size={24}/><strong>Meta não disponível neste recorte</strong><p>Consulte um período sem filtro de etapa/situação. Áreas sociais individuais não possuem meta separada.</p></div>:<>
            <div className="bi-goal-number"><strong>{(t.target>0?t.won_value/t.target*100:0).toLocaleString('pt-BR',{maximumFractionDigits:1})}%</strong><span>de {formatCurrency(t.target)} de meta</span></div>
            <ResponsiveContainer width="100%" height={170}><BarChart data={[{name:'Período',meta:t.target,realizado:t.won_value}]}><XAxis dataKey="name"/><YAxis tickFormatter={v=>`${Math.round(Number(v)/1000)} mil`} width={65}/><Tooltip formatter={v=>formatCurrency(Number(v))}/><Legend/>
              <Bar name="Meta" dataKey="meta" fill="var(--studio-chart-neutral)"/><Bar name="Negócios ganhos" dataKey="realizado" fill="var(--studio-success)"/>
            </BarChart></ResponsiveContainer></>}
        </Chart>
        </>}
        {view==='pipeline'&&<>
        <Chart title="Distribuição da safra" description="Situação atual das oportunidades criadas no período.">
          <ResponsiveContainer width="100%" height={270}><BarChart data={data.distribution} layout="vertical" margin={{left:5,right:20}}>
            <XAxis type="number" allowDecimals={false}/><YAxis dataKey="status" type="category" width={65}/><Tooltip/><Bar dataKey="count" name="Oportunidades" fill="var(--studio-chart-neutral)" radius={[0,5,5,0]}/>
          </BarChart></ResponsiveContainer>
        </Chart>
        <Chart title="Concentração no Funil" description="Clique em uma etapa para explorar as negociações." className="bi-chart-wide">
          <div className="bi-funnel">{data.stages.map(s=><button key={s.stage} aria-pressed={stage===s.stage} onClick={()=>setStage(stage===s.stage?'':s.stage)}>
            <span>{OPPORTUNITY_STAGE_LABEL[s.stage]}</span><div><i style={{width:`${s.count===0?0:Math.max(2,s.count/Math.max(1,...data.stages.map(v=>v.count))*100)}%`}}/></div><b>{s.count}</b></button>)}</div>
        </Chart>
        </>}
        {view==='results'&&user.role==='ADMIN'&&<Chart title="Resultados por responsável" description="Inclui administradores com atuação comercial; clique para filtrar." className="bi-chart-wide">
          {data.owners.length?<><ResponsiveContainer width="100%" height={Math.max(240,data.owners.length*36)}><BarChart data={data.owners} layout="vertical" margin={{left:0,right:15}}>
            <XAxis type="number" allowDecimals={false}/><YAxis type="category" dataKey="name" width={115} tick={{fontSize:11}}/><Tooltip/><Legend/>
            <Bar dataKey="created" name="Criadas" fill="var(--studio-chart-neutral)" onClick={row=>{if(row.id){setOwner(String(row.id));setScope('team');}}}/>
            <Bar dataKey="won" name="Ganhas" fill="var(--studio-success)"/>
          </BarChart></ResponsiveContainer><details><summary>Detalhamento por responsável</summary><DataTable headers={['Responsável','Criadas','Ganhas','Perdidas','Valor ganho']} rows={data.owners.map(p=>[p.name,p.created,p.won,p.lost,formatCurrency(p.value)])}/></details></>:<p className="bi-empty">Nenhum resultado neste período.</p>}
        </Chart>}
        {view==='activity'&&<>
        <Chart title="Ritmo das atividades" description="Quantidade de compromissos por data de início." className={user.role==='ADMIN'?'':'bi-chart-full'}>
          <ResponsiveContainer width="100%" height={235}><BarChart data={data.timeline}><CartesianGrid vertical={false} strokeDasharray="3 3"/><XAxis dataKey="month" tick={{fontSize:11}}/><YAxis allowDecimals={false}/><Tooltip/><Bar dataKey="activities" name="Atividades" fill="var(--studio-chart-neutral)" radius={[4,4,0,0]}/></BarChart></ResponsiveContainer>
        </Chart>
        </>}
      </section>
      {view==='pipeline'&&<section className="bi-followup"><div><span className="bi-eyebrow">PRÓXIMOS PASSOS</span><h3>Negociações que pedem acompanhamento</h3><p>Sem atualização há pelo menos 14 dias. Use o Funil para revisar.</p></div>
        {data.stale.length?<div className="bi-stale-list">{data.stale.map(d=><button key={d.id} onClick={()=>onOpen(d.id)}><span><strong>{d.client}</strong><small>{d.owner} · {OPPORTUNITY_STAGE_LABEL[d.stage!]}</small></span><ArrowUpRight size={18}/></button>)}</div>:<div className="bi-empty-inline"><CalendarDays size={20}/> Nenhuma negociação parada neste recorte.</div>}
      </section>}
      <details className="bi-methodology"><summary>Como os indicadores são calculados</summary>{Object.entries(data.rules).map(([key,text])=><p key={key}>{text}</p>)}<p>Adesões realizadas e faturamento financeiro: dados ainda não disponíveis.</p></details>
    </div>}
  </div>;
}

function Kpi({label,value,help,icon:Icon}:{label:string;value:string;help:string;icon:typeof Target}) {
  return <article><div><span>{label}</span><Icon size={18}/></div><strong>{value}</strong><small>{help}</small></article>;
}
function Chart({title,description,children,className=''}:{title:string;description:string;children:React.ReactNode;className?:string}) {
  return <article className={`bi-chart ${className}`}><header><h3>{title}</h3><p>{description}</p></header>{children}</article>;
}
function DataTable({headers,rows}:{headers:string[];rows:(string|number)[][]}) {
  return <div className="bi-table-scroll"><table><thead><tr>{headers.map(h=><th key={h}>{h}</th>)}</tr></thead><tbody>{rows.map((row,i)=><tr key={i}>{row.map((v,j)=><td key={j}>{v}</td>)}</tr>)}</tbody></table></div>;
}
