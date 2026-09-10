// Explicit opt-in: exercises real HTTPS endpoints using fictitious demo data.
import assert from 'node:assert/strict';
const base=process.env.TEST_PUBLIC_URL;
if(!base||(!base.startsWith('https://')&&!/^http:\/\/127\.0\.0\.1:\d+$/.test(base)))throw new Error('Defina TEST_PUBLIC_URL com HTTPS ou servidor local 127.0.0.1.');
const password=process.env.TEST_DEMO_PASSWORD;
if(!password)throw new Error('Defina TEST_DEMO_PASSWORD.');
const sessions=[];let checks=0;
async function request(route,{session,method='GET',body,expected=200,origin=base}={}){
 const response=await fetch(base+route,{method,redirect:'manual',signal:AbortSignal.timeout(45000),headers:{Origin:origin,...(session?{Cookie:session.cookie}:{}),...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
 assert.equal(response.status,expected,`${method} ${route}: esperado ${expected}, recebido ${response.status}`);checks++;
 return response;
}
async function login(name){
 const response=await request('/api/auth/login',{method:'POST',body:{email:`${name}@demo.master.local`,password,remember:false}});
 const raw=response.headers.get('set-cookie');assert(raw?.includes('HttpOnly')&&(!base.startsWith('https://')||raw.includes('Secure')),'Cookie deve ser HttpOnly e Secure em HTTPS');
 const session={cookie:raw.split(';')[0]};sessions.push(session);session.user=await(await request('/api/auth/me',{session})).json();return session;
}
try{
 await request('/');await request('/api/auth/me',{expected:401});
 const admin=await login('georginia'),seller=await login('carlos'),other=await login('maria');
 assert.equal(admin.user.role,'ADMIN');assert.equal(seller.user.role,'VENDEDOR');
 for(const route of ['/painel','/agenda','/quadro','/equipe','/relatorios','/configuracoes'])await request(route,{session:admin});
 const all=await(await request('/api/appointments',{session:admin})).json();
 const mine=await(await request('/api/appointments',{session:seller})).json();
 assert(all.length>=30&&mine.length>0);assert(mine.every(a=>a.owner_id===seller.user.id));
 const foreign=all.find(a=>a.owner_id!==seller.user.id);assert(foreign);
 await request(`/api/appointments/${foreign.id}`,{session:seller,expected:404});
 await request('/api/team',{session:seller,method:'POST',body:{},expected:403});
 await request('/api/appointments',{session:seller,method:'POST',body:{},origin:'https://example.invalid',expected:403});
 const input={client:'DEMO · Verificação dos fluxos',category:'Geral',type:'Tarefa',starts_at:'2026-09-14T18:00:00-03:00',ends_at:'2026-09-14T18:30:00-03:00',owner_id:seller.user.id,phone:'11999990000',location:'Master · teste',link:'https://meet.google.com/abc-defg-hij',notes:'Registro fictício do teste de persistência e permissões.',status:'PENDENTE',reminder_minutes:[15,30]};
 const created=await(await request('/api/appointments',{session:seller,method:'POST',body:input})).json();
 for(const field of ['phone','location','link','notes','category'])assert.equal(created[field],input[field]);
 assert.deepEqual(created.reminder_minutes,[15,30]);
 await request('/api/appointments',{session:seller,method:'POST',body:{...input,override_conflict:true},expected:409});
 await request(`/api/appointments/${created.id}`,{session:seller,method:'PUT',body:{...input,version:created.version,location:'Master · editado'}});
 await request(`/api/appointments/${created.id}`,{session:other,expected:404});
 await request(`/api/appointments/${created.id}/status`,{session:seller,method:'PATCH',body:{status:'NAO_REALIZADA',reason:'',version:created.version+1},expected:400});
 await request(`/api/appointments/${created.id}/status`,{session:seller,method:'PATCH',body:{status:'CANCELADA',reason:' ',version:created.version+1},expected:400});
 const done=await(await request(`/api/appointments/${created.id}/status`,{session:seller,method:'PATCH',body:{status:'REALIZADA',reason:'',version:created.version+1}})).json();
 assert.equal(done.status,'REALIZADA');
 const persisted=await(await request(`/api/appointments/${created.id}`,{session:admin})).json();
 assert.equal(persisted.appointment.status,'REALIZADA');assert.equal(persisted.appointment.location,'Master · editado');assert(persisted.history.length>=3);
 const filtered=await(await request('/api/appointments?category=Geral&q=Verificação',{session:seller})).json();assert(filtered.some(a=>a.id===created.id));assert(filtered.every(a=>a.owner_id===seller.user.id&&a.category==='Geral'));
 await request('/api/reports/csv',{session:admin});
 console.log(`OK: ${checks} verificações HTTP; login ADMIN/VENDEDOR, páginas, criação, persistência, histórico, RLS, motivo, CSV e origem.`);
}finally{
 for(const session of sessions){await request('/api/auth/logout',{session,method:'POST',body:{}});await request('/api/auth/me',{session,expected:401});}
 console.log('Logout e revogação de todas as sessões de teste: OK.');
}
