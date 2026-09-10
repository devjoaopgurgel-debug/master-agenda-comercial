'use client';
import { Dialog,DialogContent,DialogTitle,DialogDescription } from '@/components/ui/dialog';
export function Confirm({title,description,label='Confirmar',onCancel,onConfirm,busy=false}:{title:string;description:string;label?:string;onCancel:()=>void;onConfirm:()=>void;busy?:boolean}){
 return <Dialog open onOpenChange={open=>{if(!open&&!busy)onCancel();}}><DialogContent className="master-dialog confirmation-dialog"><DialogTitle>{title}</DialogTitle><DialogDescription>{description}</DialogDescription><div className="editor-actions"><button type="button" className="secondary" disabled={busy} onClick={onCancel}>Voltar</button><button type="button" className="primary" disabled={busy} onClick={onConfirm}>{busy?'Salvando…':label}</button></div></DialogContent></Dialog>;
}
