'use client';
import { useEffect, useState } from 'react';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { AREA_LABEL, CATEGORIES, OPPORTUNITY_STAGE_LABEL, formatCurrency, dayLabel, profileAreas, type Appointment, type OpportunityStage, type History, type Profile } from '@/lib/domain';
import { api, Picker } from './shared';
import { canManageOpportunity, OpportunityDeleteDialog, OpportunityStageDialog, OpportunityStagePicker, updateOpportunityStage } from './opportunity-actions';

export function OpportunityEditor({ user, team, opportunity, startEditing, onClose, onSaved, onSchedule, onDeleted }: {
  user:Profile; team:Profile[]; opportunity?:Appointment; onClose:()=>void; onSaved:()=>void;
  onSchedule:(opportunity:Appointment)=>void;
  startEditing?: boolean;
  onDeleted: () => void;
}) {
  const [client,setClient]=useState(opportunity?.client || '');
  const [owner,setOwner]=useState(opportunity?.owner_id || user.id);
  const [category,setCategory]=useState<string>(opportunity?.category || (user.role==='ADMIN'?'Formatura':AREA_LABEL[profileAreas(user)[0]]));
  const [phone,setPhone]=useState(opportunity?.phone || '');
  const [notes,setNotes]=useState(opportunity?.notes || '');
  const [value,setValue]=useState(opportunity?.opportunity_value == null?'':String(opportunity.opportunity_value));
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [detail,setDetail]=useState<{history:History[];activities:Appointment[]}|null>(null);
  const locked = opportunity ? !canManageOpportunity(user, opportunity) : false;
  const [editing, setEditing] = useState(!opportunity || !!startEditing);
  const [action, setAction] = useState<'delete' | 'stage' | 'GANHO' | 'PERDA' | null>(null);
  async function selectStage(stage: OpportunityStage) {
    if (!opportunity || locked || busy) return;
    if (stage === 'GANHO' || stage === 'PERDA') {
      setAction(stage);
      return;
    }
    setAction(null);
    setBusy(true);
    setError('');
    try {
      await updateOpportunityStage(opportunity, stage, opportunity.opportunity_value, '');
      onSaved();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Não foi possível alterar a etapa.');
    } finally {
      setBusy(false);
    }
  }
  const person=team.find(p=>p.id===owner) || user;
  const areas=person.role==='ADMIN'?CATEGORIES:profileAreas(person).map(area=>AREA_LABEL[area]);
  useEffect(()=>{
    if(opportunity) api<{history:History[];activities:Appointment[]}>(`/api/opportunities/${opportunity.id}`)
      .then(setDetail).catch(e=>setError(e.message));
  },[opportunity]);
  return <><Dialog open onOpenChange={open=>!open&&!busy&&onClose()}>
    <DialogContent className="master-dialog opportunity-stage-dialog studio-opportunity-panel">
      <DialogTitle>{opportunity?.client || 'Nova oportunidade'}</DialogTitle>
      <DialogDescription>{opportunity ? OPPORTUNITY_STAGE_LABEL[opportunity.opportunity_stage!] : 'Cadastre os dados comerciais do cliente.'}</DialogDescription>
      {editing && !locked ? <form onSubmit={async event=>{
        event.preventDefault(); setBusy(true); setError('');
        try { await api(opportunity?`/api/opportunities/${opportunity.id}`:'/api/opportunities',{
          method:opportunity?'PUT':'POST', body:JSON.stringify({client,phone,category,owner_id:owner,notes,
            opportunity_value:value===''?null:Number(value),version:opportunity?.version}),
        }); onSaved(); } catch(e){setError(e instanceof Error?e.message:'Não foi possível salvar.');}finally{setBusy(false);}
      }}>
        <fieldset disabled={busy || locked} className="opportunity-editor-fields">
          <label>Cliente *<input required minLength={2} maxLength={160} value={client} onChange={e=>setClient(e.target.value)}/></label>
          {user.role==='ADMIN' && <div className="form-label">Responsável<Picker label="Responsável pela oportunidade" value={owner}
            onChange={id=>{setOwner(id);const p=team.find(t=>t.id===id);if(p?.role==='VENDEDOR')setCategory(AREA_LABEL[profileAreas(p)[0]]);}}
            options={team.filter(p=>p.active).map(p=>({value:p.id,label:p.name}))}/></div>}
          <div className="form-label">Área comercial<Picker label="Área da oportunidade" value={category} onChange={setCategory}
            options={areas.map(c=>({value:c,label:c}))}/></div>
          <label>Telefone<input maxLength={40} value={phone} onChange={e=>setPhone(e.target.value)}/></label>
          <label>Valor previsto (R$)<input type="number" min={0} step="0.01" max="999999999999.99" value={value} onChange={e=>setValue(e.target.value)}/></label>
          <label>Observações<textarea maxLength={5000} value={notes} onChange={e=>setNotes(e.target.value)}/></label>
        </fieldset>
        {opportunity && <p className="field-help">Etapa: {OPPORTUNITY_STAGE_LABEL[opportunity.opportunity_stage!]}. Altere a etapa pelo Funil.</p>}
        {error && <p className="alert error" role="alert">{error}</p>}
        <div className="editor-actions"><button type="button" className="secondary" onClick={onClose}>Fechar</button>
          <button className="primary" disabled={busy}>{busy?'Salvando…':'Salvar oportunidade'}</button>
        </div>
      </form> : opportunity && <section className="studio-deal-summary" aria-label="Visão geral da oportunidade">
        <dl>
          <div><dt>Área comercial</dt><dd>{opportunity.category}</dd></div>
          <div><dt>Responsável</dt><dd>{opportunity.owner_name}</dd></div>
          <div><dt>Valor</dt><dd>{opportunity.opportunity_value == null ? 'A definir' : formatCurrency(opportunity.opportunity_value)}</dd></div>
          <div><dt>Contato</dt><dd>{opportunity.phone || 'Não informado'}</dd></div>
        </dl>
        {opportunity.notes && <div><h3>Observações</h3><p>{opportunity.notes}</p></div>}
        {opportunity.opportunity_loss_reason && <div><h3>Justificativa da perda</h3><p>{opportunity.opportunity_loss_reason}</p></div>}
        {error && <p className="alert error" role="alert">{error}</p>}
        {!locked && <div className="studio-detail-actions">
          <button type="button" className="primary" disabled={busy} onClick={() => setEditing(true)}>Editar</button>
          <button type="button" className="secondary" disabled={busy} onClick={() => setAction('stage')}>{busy ? 'Movendo…' : 'Alterar etapa'}</button>
          <button type="button" className="text-button danger-text" disabled={busy} onClick={() => setAction('delete')}>Excluir oportunidade</button>
        </div>}
      </section>}
      {opportunity && <section className="studio-deal-activities">
        <header><h3>Atividades vinculadas</h3>
          <button type="button" className="secondary" disabled={busy} onClick={() => onSchedule(opportunity)}>Agendar atividade</button>
        </header>
        {detail?.activities.map(a => <p key={a.id}>{a.type} · {dayLabel(a.starts_at)} · {a.client}</p>)}
        {detail?.activities.length === 0 && <p className="muted">Nenhuma atividade agendada.</p>}
        {detail && <details><summary>Histórico comercial</summary>
          {detail.history.map(h => <p key={h.id}>{h.actor_name} · {h.action} · {dayLabel(h.created_at)}</p>)}
        </details>}
      </section>}
    </DialogContent>
  </Dialog>
  {opportunity && !locked && action === 'stage' &&
    <OpportunityStagePicker appointment={opportunity} onClose={() => setAction(null)} onSelect={stage => void selectStage(stage)} />}
  {opportunity && !locked && (action === 'GANHO' || action === 'PERDA') &&
    <OpportunityStageDialog appointment={opportunity} stage={action} onClose={() => setAction(null)} onSaved={onSaved} />}
  {opportunity && !locked && action === 'delete' &&
    <OpportunityDeleteDialog appointment={opportunity} onClose={() => setAction(null)} onSaved={onDeleted} />}
  </>;
}
