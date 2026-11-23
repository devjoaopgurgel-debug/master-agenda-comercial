'use client';
import { useEffect, useState } from 'react';
import { api } from './shared';

type Preference={phone_e164:string;enabled:boolean;consent_at:string|null};

export function WeeklyWhatsAppSettings({onMessage}:{onMessage:(message:string)=>void}){
  const [loading,setLoading]=useState(true);
  const [saving,setSaving]=useState(false);
  const [phone,setPhone]=useState('');
  const [enabled,setEnabled]=useState(false);
  const [consent,setConsent]=useState(false);
  const [error,setError]=useState('');
  const [savedEnabled,setSavedEnabled]=useState(false);
  const [preview,setPreview]=useState<{
    simulated:boolean; sent:boolean; message:string; notice:string; recipient_masked:string;
  }|null>(null);
  const [previewing,setPreviewing]=useState(false);
  useEffect(()=>{
    let current=true;
    api<Preference|null>('/api/whatsapp/weekly/preferences')
      .then(data=>{
        if(!current)return;
        setPhone(data?.phone_e164||'');
        setEnabled(Boolean(data?.enabled));
        setConsent(Boolean(data?.consent_at));
        setSavedEnabled(Boolean(data?.enabled));
        setLoading(false);
      })
      .catch(e=>{if(current){setError(e.message);setLoading(false);}});
    return ()=>{current=false};
  },[]);
  const submit=async(event:React.SyntheticEvent<HTMLFormElement>)=>{
    event.preventDefault();
    setSaving(true);setError('');setPreview(null);
    try{
      await api('/api/whatsapp/weekly/preferences',{
        method:'PUT',
        body:JSON.stringify({phone_e164:phone.trim(),enabled,consent}),
      });
      setSavedEnabled(enabled);
      onMessage(enabled
        ?'Preferência salva. O envio só será ativado quando a administração configurar a integração oficial.'
        :'Lembrete por WhatsApp desativado para sua conta.');
    }catch(e){setError(e instanceof Error?e.message:'Não foi possível salvar.');}
    finally{setSaving(false);}
  };
  const simulate=async()=>{
    setPreviewing(true);
    setError('');
    try{
      const result=await api<{
        simulated:boolean; sent:boolean; message:string; notice:string; recipient_masked:string;
      }>('/api/whatsapp/weekly/simulate',{method:'POST',body:'{}'});
      setPreview(result);
    }catch(cause){
      setError(cause instanceof Error?cause.message:'Falha na simulação.');
    }finally{
      setPreviewing(false);
    }
  };
  return <section className="panel weekly-whatsapp-preference" aria-label="Lembrete da Agenda no WhatsApp">
    <h2>Lembrete da Agenda pelo WhatsApp</h2>
    <p>Receba um aviso no domingo para preencher os compromissos da semana seguinte.
      O serviço ainda precisa da integração oficial e de autorização da administração para enviar.</p>
    {loading?<p>Carregando preferência...</p>:<form onSubmit={event=>void submit(event)}>
      <label>Seu número com DDI (exemplo: +5584999999999)
        <input type="tel" autoComplete="tel" required value={phone} placeholder="+55..."
          onChange={event=>setPhone(event.target.value)} maxLength={16}/>
      </label>
      <label className="wa-consent-check">
        <input type="checkbox" checked={enabled}
          onChange={event=>setEnabled(event.target.checked)}/>
        Quero receber o lembrete semanal no meu WhatsApp.
      </label>
      {enabled&&<label className="wa-consent-check">
        <input type="checkbox" checked={consent} required
          onChange={event=>setConsent(event.target.checked)}/>
        Autorizo expressamente mensagens de lembrete do Master Agenda nesse número.
      </label>}
      {error&&<p className="alert error" role="alert">{error}</p>}
      <button className="primary" type="submit" disabled={saving|| (enabled&&!consent)}>
        {saving?'Salvando...':'SALVAR PREFERÊNCIA'}
      </button>
    </form>}
    {process.env.NEXT_PUBLIC_MASTER_REVIEW_DEMO === 'true' && !loading && (
      <div className="weekly-reminder-demo">
        <div>
          <strong>Teste seguro do lembrete</strong>
          <p>A simulação não conecta ao WhatsApp. Nenhuma mensagem será enviada.</p>
        </div>
        <button type="button" className="secondary" disabled={previewing || !savedEnabled}
          onClick={()=>void simulate()}>
          {previewing?'Simulando...':'Simular envio de domingo'}
        </button>
        {!savedEnabled&&<small>Primeiro ative a preferência, confirme o consentimento e clique em Salvar.</small>}
        {preview&&<div className="reminder-preview" role="status">
          <strong>Simulação concluída · destino {preview.recipient_masked}</strong>
          <p>{preview.notice}</p>
          <pre>{preview.message}</pre>
          <small>Enviado: NÃO. Somente pré-visualização de teste.</small>
        </div>}
      </div>
    )}
  </section>;
}
