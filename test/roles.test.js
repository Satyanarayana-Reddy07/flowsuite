const test=require('node:test'),assert=require('node:assert');
const base=process.env.BASE_URL||'http://localhost:3000';
const call=async(path,method,token,body)=>{const r=await fetch(base+'/api'+path,{method,headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:body&&JSON.stringify(body)});return {status:r.status,body:await r.json()}};
const mail=n=>`${n}${Date.now()}${Math.random().toString(36).slice(2,7)}@test.com`;
const owner=async n=>{const email=mail(n);return {email,token:(await call('/auth/register','POST','',{organization:n,name:n,email,password:'password123'})).body.access}};
const join=async(o,role)=>{const inv=await call('/invites','POST',o.token,{email:mail(role),role});
 return (await call('/invites/accept','POST','',{token:inv.body.token,name:role,password:'password123'})).body.access};

test('Member is blocked by the API, not only the UI',async()=>{const o=await owner('r'),m=await join(o,'Member');
 const p=(await call('/projects','POST',o.token,{name:'p'})).body;
 const t=(await call('/tasks','POST',o.token,{project_id:p.id,title:'not mine'})).body;
 assert.deepStrictEqual((await call('/projects','GET',m)).body,[]);
 for(const [path,method,body] of [['/projects','POST',{name:'x'}],['/projects/'+p.id,'DELETE'],['/tasks','POST',{project_id:p.id,title:'x'}],
  ['/customers','GET'],['/members','GET'],['/invites','POST',{email:mail('x')}],['/usage','GET'],['/audit','GET'],['/billing/plan','POST',{plan:'Starter'}]])
  assert.strictEqual((await call(path,method,m,body)).status,403,method+' '+path);
 assert.strictEqual((await call('/tasks/'+t.id,'PATCH',m,{status:'Done'})).status,404)});

test('Manager and Admin cannot do Owner actions',async()=>{const o=await owner('s'),mgr=await join(o,'Manager'),adm=await join(o,'Admin');
 assert.strictEqual((await call('/usage','GET',mgr)).status,403);
 assert.strictEqual((await call('/billing/plan','POST',adm,{plan:'Starter'})).status,403)});

test('pending invite can be listed and cancelled only by its own organization',async()=>{const a=await owner('i'),b=await owner('j'),email=mail('p');
 await call('/invites','POST',a.token,{email});
 assert.strictEqual((await call('/invites','GET',a.token)).body[0].email,email);
 assert.deepStrictEqual((await call('/invites','GET',b.token)).body,[]);
 const path='/invites/'+encodeURIComponent(email);
 assert.strictEqual((await call(path,'DELETE',b.token)).status,404);
 assert.strictEqual((await call(path,'DELETE',a.token)).status,200);
 assert.deepStrictEqual((await call('/invites','GET',a.token)).body,[])});

test('other organization stays isolated; bad input is rejected',async()=>{const a=await owner('a'),b=await owner('b');
 await call('/customers','POST',a.token,{name:'secret'});
 const me=(await call('/me','GET',a.token)).body;
 assert.deepStrictEqual((await call('/customers','GET',b.token)).body,[]);
 assert.strictEqual((await call('/members/'+me.id,'DELETE',b.token)).status,404);
 assert.strictEqual((await call('/invites','POST',b.token,{email:a.email})).status,409);
 assert.strictEqual((await call('/projects/abc','PATCH',a.token,{name:'x'})).status,400)});
