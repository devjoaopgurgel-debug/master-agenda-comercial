'use client';
import { useEffect, useState } from 'react';
import { addDays, dateKey, formatCurrency } from '@/lib/domain';
import { api } from './shared';
import type { WeeklyTargetRow } from '@/lib/server/weekly-targets';

type WeeklyResult = {
  week_start:string;
  rows:WeeklyTargetRow[];
  realized:{formatura:number;corporate_social:number};
};
type Field = 'adhesions'|'contracts'|'formaturaRevenue'|'corporateRevenue';
type Values = Record<Field,string>;
const initial:Values={adhesions:'',contracts:'',formaturaRevenue:'',corporateRevenue:''};

export function mondayOf(value:string){
  const day=new Date(`${value}T12:00:00-03:00`).getUTCDay();
  return addDays(value,-((day+6)%7));
}

export function WeeklyTargets({sellerId,onMessage}:{
  sellerId:string;onMessage:(text:string)=>void;
}){
  const [day,setDay]=useState(dateKey());
  const weekStart=mondayOf(day);
  return <section className="panel weekly-targets-panel" aria-label="Metas semanais">
    <div className="panel-heading">
      <div><h2>Metas semanais</h2>
        <p>Independentes das metas mensais. Semana de segunda a domingo.</p></div>
      <label>Escolha uma data da semana
        <input type="date" value={day} onChange={e=>setDay(e.target.value || dateKey())}/>
      </label>
    </div>
    <p>Período: {weekStart.split('-').reverse().join('/')} a {addDays(weekStart,6).split('-').reverse().join('/')}</p>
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
