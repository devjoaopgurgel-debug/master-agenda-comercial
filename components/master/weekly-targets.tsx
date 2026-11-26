'use client';
import { useEffect, useState } from 'react';
import { addDays, dateKey, formatCurrency, weekStart as mondayOf } from '@/lib/domain';
import { ExportReport } from './report-center';
import { api } from './shared';
import type { WeeklyTargetRow } from '@/lib/server/weekly-targets';
import { ChevronLeft, ChevronRight, Target, Wallet, FileCheck2 } from 'lucide-react';
import { ContextHelp } from './context-help';
import { PerformanceMetricCard } from './performance-metric-card';

type WeeklyResult = {
  week_start:string;
  rows:WeeklyTargetRow[];
  realized:{formatura:number;corporate_social:number;formatura_contracts:number};
};
type Field = 'adhesions'|'contracts'|'formaturaRevenue'|'corporateRevenue';
type Values = Record<Field,string>;
const initial:Values={adhesions:'',contracts:'',formaturaRevenue:'',corporateRevenue:''};

export function PersonalWeeklyTargets({ sellerId }: { sellerId: string }) {
  const [day, setDay] = useState(dateKey());
  const weekStart = mondayOf(day);
  return (
    <section className="panel weekly-targets-panel" aria-label="Minhas metas semanais">
      <div className="panel-heading">
        <div><h2>Minhas metas semanais</h2><p>De {dateLabel(weekStart)} a {dateLabel(addDays(weekStart, 6))}</p></div>
        <div className="studio-week-navigation">
          <button className="secondary" type="button" aria-label="Semana anterior"
            onClick={() => setDay(addDays(weekStart, -7))}><ChevronLeft size={16} /></button>
          <label>Semana<input type="date" value={day} onChange={event => setDay(event.target.value || dateKey())} /></label>
          <button className="secondary" type="button" aria-label="Próxima semana"
            onClick={() => setDay(addDays(weekStart, 7))}><ChevronRight size={16} /></button>
        </div>
      </div>
      <ExportReport module="desempenho" defaults={{owner:sellerId,kind:'metas-semanais',from:weekStart,to:addDays(weekStart,6)}}/>
      <PersonalWeeklyResults key={weekStart} sellerId={sellerId} weekStart={weekStart} />
    </section>
  );
}

function dateLabel(date: string) {
  return date.split('-').reverse().join('/');
}

function PersonalWeeklyResults({ sellerId, weekStart }: { sellerId: string; weekStart: string }) {
  const [data, setData] = useState<WeeklyResult | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    api<WeeklyResult>(`/api/targets/weekly?seller=${encodeURIComponent(sellerId)}&week=${weekStart}`, {
      signal: controller.signal,
    }).then(result => {
      if (!controller.signal.aborted) setData(result);
    }).catch(cause => {
      if (!controller.signal.aborted) setError(cause.message);
    });
    return () => controller.abort();
  }, [sellerId, weekStart, attempt]);

  if (error) return <p className="alert error" role="alert">{error} <button type="button" onClick={() => {
    setError('');
    setAttempt(value => value + 1);
  }}>Tentar novamente</button></p>;
  if (!data) return <output className="studio-target-empty">Carregando metas da semana…</output>;
  const formatura = data.rows.find(row => row.segment === 'FORMATURA');
  const social = data.rows.find(row => row.segment === 'CORPORATIVO_SOCIAL');
  const progress = (target: number, realized: number) => ({
    target, realized, attainment: target > 0 ? realized / target * 100 : null,
  });
  return (
    <div className="studio-weekly-results">
      {formatura ? <section>
        <h3>Formatura</h3>
        <PerformanceMetricCard icon={Wallet} label="Valor ganho" currency
          progress={progress(formatura.revenue_target, data.realized.formatura)} />
        <PerformanceMetricCard icon={FileCheck2} label="Contratos"
          progress={progress(formatura.contracts_target ?? 0, data.realized.formatura_contracts)} />
        <p className="studio-target-empty">Meta de adesões: <strong>{formatura.adhesions_target}</strong>. Realizado indisponível.</p>
      </section> : <p className="studio-target-empty"><Target size={16} /> Formatura sem meta nesta semana.</p>}
      {social ? <section>
        <h3>Corporativo / Social</h3>
        <PerformanceMetricCard icon={Wallet} label="Valor ganho" currency
          progress={progress(social.revenue_target, data.realized.corporate_social)} />
      </section> : <p className="studio-target-empty"><Target size={16} /> Corporativo / Social sem meta nesta semana.</p>}
    </div>
  );
}

export function WeeklyTargets({sellerId,onMessage}:{
  sellerId:string;onMessage:(text:string)=>void;
}){
  const [day,setDay]=useState(dateKey());
  const weekStart=mondayOf(day);
  return <section className="panel weekly-targets-panel" aria-label="Metas semanais">
    <div className="panel-heading">
      <div><h2 className="studio-heading-with-help">Metas semanais <ContextHelp title="Semana da meta">Escolha qualquer data da semana. A meta e o realizado usam o intervalo de segunda a domingo e não mudam as metas mensais.</ContextHelp></h2>
        <p>Independentes das metas mensais. Semana de segunda a domingo.</p></div>
      <label>Escolha uma data da semana
        <input type="date" value={day} onChange={e=>setDay(e.target.value || dateKey())}/>
      </label>
    </div>
    <p>Período: {weekStart.split('-').reverse().join('/')} a {addDays(weekStart,6).split('-').reverse().join('/')}</p>
    <ExportReport module="desempenho" defaults={{owner:sellerId,kind:'metas-semanais',from:weekStart,to:addDays(weekStart,6)}}/>
    <WeeklyTargetEditor key={`${sellerId}:${weekStart}`}
      sellerId={sellerId} weekStart={weekStart} onMessage={onMessage}/>
  </section>;
}

function WeeklyTargetEditor({sellerId,weekStart,onMessage}:{
  sellerId:string;weekStart:string;onMessage:(text:string)=>void;
}){
  const [data,setData]=useState<WeeklyResult|null>(null);
  const [values,setValues]=useState<Values>(initial);
  const [selected,setSelected]=useState({formatura:false,corporate_social:false});
  const [loading,setLoading]=useState(true);
  const [saving,setSaving]=useState(false);
  const [error,setError]=useState('');
  const [revision,setRevision]=useState(0);
  useEffect(()=>{
    let current=true;
    api<WeeklyResult>(`/api/targets/weekly?seller=${encodeURIComponent(sellerId)}&week=${weekStart}`)
      .then(result=>{
        if(!current)return;
        setData(result);
        const form=result.rows.find(r=>r.segment==='FORMATURA');
        const corp=result.rows.find(r=>r.segment==='CORPORATIVO_SOCIAL');
        setSelected({formatura:Boolean(form),corporate_social:Boolean(corp)});
        setValues({
          adhesions:form?String(form.adhesions_target):'',
          contracts:form?String(form.contracts_target):'',
          formaturaRevenue:form?String(form.revenue_target):'',
          corporateRevenue:corp?String(corp.revenue_target):'',
        });
        setLoading(false);
      })
      .catch(cause=>{
        if(current){setError(cause instanceof Error?cause.message:'Falha ao carregar a semana.');setLoading(false);}
      });
    return ()=>{current=false};
  },[sellerId,weekStart,revision]);

  const field=(label:string,name:Field,integer=false)=><label>
    {label}
    <input type="number" min={0} step={integer?1:'0.01'} max={integer?'2147483647':'999999999999.99'}
      value={values[name]} onChange={e=>setValues(prev=>({...prev,[name]:e.target.value}))}/>
  </label>;
  const number=(name:Field,integer=false)=>{
    if(values[name].trim()==='')return null;
    const n=Number(values[name]);
    return Number.isFinite(n)&&n>=0&&(!integer||Number.isInteger(n))?n:null;
  };
  const save=async()=>{
    if(!data || (!selected.formatura&&!selected.corporate_social)){
      onMessage('Selecione Formatura, Corporativo / Social ou as duas áreas.');
      return;
    }
    const a=number('adhesions',true),c=number('contracts',true),
      f=number('formaturaRevenue'),s=number('corporateRevenue');
    if((selected.formatura&&(a===null||c===null||f===null))||
       (selected.corporate_social&&s===null)){
      onMessage('Preencha somente os campos da área selecionada com valores válidos.');
      return;
    }
    setSaving(true);
    try{
      await api(`/api/targets/weekly/${sellerId}`,{
        method:'PUT',
        body:JSON.stringify({
          week_start:weekStart,
          ...(selected.formatura?{
            formatura:{
              adhesions_target:a,contracts_target:c,revenue_target:f,
              version:data.rows.find(r=>r.segment==='FORMATURA')?.version??null,
            },
          }:{}),
          ...(selected.corporate_social?{
            corporate_social:{
              revenue_target:s,
              version:data.rows.find(r=>r.segment==='CORPORATIVO_SOCIAL')?.version??null,
            },
          }:{}),
        }),
      });
      onMessage('Metas semanais salvas. Histórico preservado.');
      setRevision(r=>r+1);
    }catch(cause){onMessage(cause instanceof Error?cause.message:'Não foi possível salvar.');}
    finally{setSaving(false);}
  };
  if(loading)return <p>Carregando metas da semana...</p>;
  if(error)return <p role="alert" className="alert error">{error}</p>;
  return <div className="weekly-targets-editor">
    <div className="target-segment-options">
      <label><input type="checkbox" checked={selected.formatura}
        onChange={e=>setSelected(v=>({...v,formatura:e.target.checked}))}/>
        Formatura</label>
      <label><input type="checkbox" checked={selected.corporate_social}
        onChange={e=>setSelected(v=>({...v,corporate_social:e.target.checked}))}/>
        Corporativo / Social</label>
      <small>Desmarcar um grupo não apaga a meta já salva. O mês permanece independente.</small>
    </div>
    <div className="weekly-targets-grid">
      {selected.formatura && <fieldset>
        <legend>Formatura</legend>
        {field('Meta de adesões', 'adhesions',true)}
        {field('Meta de contratos', 'contracts',true)}
        {field('Meta de faturamento (R$)','formaturaRevenue')}
        <p>Vendas ganhas na semana: {formatCurrency(data?.realized.formatura)}</p>
      </fieldset>}
      {selected.corporate_social && <fieldset>
        <legend>Corporativo / Social</legend>
        {field('Meta de faturamento (R$)','corporateRevenue')}
        <p>Vendas ganhas na semana: {formatCurrency(data?.realized.corporate_social)}</p>
      </fieldset>}
      {!selected.formatura&&!selected.corporate_social&&
        <p>Nenhuma área selecionada. Marque acima para cadastrar uma meta semanal.</p>}
    </div>
    <button type="button" className="primary" disabled={saving||(!selected.formatura&&!selected.corporate_social)}
      onClick={()=>void save()}>{saving?'Salvando...':'SALVAR METAS SEMANAIS'}</button>
  </div>;
}
