const test=require('node:test'),assert=require('node:assert');
const base=process.env.BASE_URL||'http://localhost:3000';
const call=async(path,method,token,body)=>{const r=await fetch(base+'/api'+path,{method,headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:body&&JSON.stringify(body)});return {status:r.status,body:await r.json()}};
const mail=n=>`${n}${Date.now()}${Math.random().toString(36).slice(2,7)}@test.com`;

test('password reset: role rules, one-time token, old session ends',async()=>{
 const reg=await call('/auth/register','POST','',{organization:'p',name:'p',email:mail('o'),password:'password123'});
 const owner=reg.body.access,ownerId=(await call('/me','GET',owner)).body.id;
 const join=async role=>{const email=mail(role),inv=await call('/invites','POST',owner,{email,role});
  const token=(await call('/invites/accept','POST','',{token:inv.body.token,name:role,password:'password123'})).body.access;
  return {email,token,id:(await call('/me','GET',token)).body.id}};
 const adm=await join('Admin'),mem=await join('Member');
 assert.strictEqual((await call(`/members/${ownerId}/reset`,'POST',adm.token)).status,403);
 assert.strictEqual((await call(`/members/${adm.id}/reset`,'POST',mem.token)).status,403);
 const other=(await call('/auth/register','POST','',{organization:'x',name:'x',email:mail('x'),password:'password123'})).body.access;
 assert.strictEqual((await call(`/members/${mem.id}/reset`,'POST',other)).status,404);
 const {token}=(await call(`/members/${mem.id}/reset`,'POST',adm.token)).body;
 assert.strictEqual((await call('/password/reset','POST','',{token,password:'newpassword1'})).status,200);
 assert.strictEqual((await call('/password/reset','POST','',{token,password:'another12345'})).status,404);
 assert.strictEqual((await call('/me','GET',mem.token)).status,401);
 assert.strictEqual((await call('/auth/login','POST','',{email:mem.email,password:'password123'})).status,401);
 assert.strictEqual((await call('/auth/login','POST','',{email:mem.email,password:'newpassword1'})).status,200)});
