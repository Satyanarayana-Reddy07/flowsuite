// Runs the app inside the test process so coverage can see it. Needs DATABASE_URL (skipped without it).
const test=require('node:test'),assert=require('node:assert');
const skip=!process.env.DATABASE_URL&&'DATABASE_URL not set';
process.env.JWT_SECRET||='test-access';process.env.REFRESH_SECRET||='test-refresh';
delete process.env.STRIPE_SECRET_KEY;

test('API and billing, in process',{skip},async t=>{
 const {app,prisma,migrate}=require('../dist/server'),billing=require('../dist/billing');
 const {Pool}=require('pg'),db=new Pool({connectionString:process.env.DATABASE_URL}); // test fixtures only
 await migrate();
 const server=app.listen(0),base=`http://localhost:${server.address().port}`;
 t.after(async()=>{server.close();await db.end();await prisma.$disconnect()});
 const call=async(method,path,token,body)=>{const r=await fetch(base+'/api'+path,{method,headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},body:body&&JSON.stringify(body)});return {status:r.status,body:await r.json()}};
 const ok=async(status,...args)=>{const r=await call(...args);assert.strictEqual(r.status,status,args[0]+' '+args[1]+' '+JSON.stringify(r.body));return r.body};
 const mail=n=>`${n}${Date.now()}${Math.random().toString(36).slice(2,7)}@test.com`;
 const signup=async()=>{const email=mail('o'),tk=await ok(201,'POST','/auth/register','',{organization:'o',name:'o',email,password:'password123'});return {email,...tk}};
 const o=await signup(),me=await ok(200,'GET','/me',o.access);
 const join=async role=>{const email=mail(role),{token}=await ok(201,'POST','/invites',o.access,{email,role});
  const tk=await ok(201,'POST','/invites/accept','',{token,name:role,password:'password123'});
  return {email,...tk,id:(await ok(200,'GET','/me',tk.access)).id}};

 await t.test('auth',async()=>{
  await ok(400,'POST','/auth/register','',{organization:'o',name:'o',email:'a@example,com',password:'password123'});
  await ok(400,'POST','/auth/register','',{organization:'o',name:'o',email:mail('s'),password:'short'});
  await ok(200,'POST','/auth/login','',{email:o.email,password:'password123'});
  await ok(401,'POST','/auth/login','',{email:o.email,password:'wrong-password'});
  await ok(200,'POST','/auth/refresh','',{refresh:o.refresh});
  await ok(401,'GET','/me','junk');
  await ok(404,'POST','/invites/accept','',{token:'nope',name:'x',password:'password123'});
 });

 await t.test('forgot password',async()=>{
  delete process.env.BREVO_API_KEY;
  const u=await signup(),id=(await ok(200,'GET','/me',u.access)).id;
  const known=await ok(200,'POST','/password/forgot','',{email:u.email});
  assert.deepStrictEqual(await ok(200,'POST','/password/forgot','',{email:mail('nobody')}),known);
  assert.strictEqual((await db.query('SELECT 1 FROM resets WHERE user_id=$1',[id])).rowCount,1);
 });

 await t.test('members and password reset',async()=>{
  const adm=await join('Admin'),mem=await join('Member');
  await ok(403,'POST','/invites',o.access,{email:mail('x')});           // Free: 3 seats
  await ok(200,'GET','/members',o.access);
  const pend=mail('p');
  await ok(200,'DELETE',`/members/${mem.id}`,o.access);
  await ok(201,'POST','/invites',o.access,{email:pend,role:'Member'});
  assert.strictEqual((await ok(200,'GET','/invites',o.access)).length,1);
  await ok(200,'DELETE',`/invites/${encodeURIComponent(pend)}`,o.access);
  await ok(404,'DELETE',`/invites/${encodeURIComponent(pend)}`,o.access);
  Object.assign(mem,await join('Member'));
  await ok(200,'PATCH',`/members/${mem.id}`,o.access,{role:'Manager'});
  await ok(400,'PATCH',`/members/${me.id}`,o.access,{role:'Member'});
  await ok(404,'PATCH','/members/999999',o.access,{role:'Member'});
  await ok(403,'POST',`/members/${me.id}/reset`,adm.access);
  await ok(404,'POST','/members/999999/reset',o.access);
  const {token}=await ok(201,'POST',`/members/${mem.id}/reset`,adm.access);
  await ok(200,'POST','/password/reset','',{token,password:'newpassword1'});
  await ok(404,'POST','/password/reset','',{token,password:'newpassword1'});
  await ok(400,'DELETE',`/members/${me.id}`,o.access);
  await ok(200,'DELETE',`/members/${mem.id}`,o.access);
  await ok(404,'DELETE',`/members/${mem.id}`,o.access);
  await ok(401,'GET','/me',mem.access);
 });

 await t.test('projects, tasks, customers, dashboard',async()=>{
  const m=await join('Member'),a=o.access;
  const p=await ok(201,'POST','/projects',a,{name:'one'});
  await ok(201,'POST','/projects',a,{name:'two'});
  await ok(403,'POST','/projects',a,{name:'three'});
  const task=await ok(201,'POST','/tasks',a,{project_id:p.id,title:'t',assignee_id:m.id});
  await ok(404,'POST','/tasks',a,{project_id:p.id,title:'t',assignee_id:999999});
  await ok(404,'POST','/tasks',a,{project_id:999999,title:'t'});
  assert.strictEqual((await ok(200,'GET','/projects',m.access)).length,1);
  assert.strictEqual((await ok(200,'GET','/tasks',m.access)).length,1);
  await ok(200,'PATCH',`/tasks/${task.id}`,m.access,{status:'Done'});
  await ok(400,'PATCH',`/tasks/${task.id}`,m.access,{status:'Later'});
  await ok(403,'GET','/customers',m.access);
  const c=await ok(201,'POST','/customers',a,{name:'c',email:'c@test.com'});
  await ok(200,'GET','/customers?page=1',a);
  const link=(st,token,pid,customer_id)=>ok(st,'PATCH',`/projects/${pid}/customer`,token,{customer_id});
  await link(200,a,p.id,c.id);
  assert.strictEqual((await ok(200,'GET','/projects',a)).find(x=>x.id===p.id).customer_id,c.id);
  await link(403,m.access,p.id,c.id);
  const other=await signup();
  const foreign=await ok(201,'POST','/customers',other.access,{name:'f'});
  await link(404,a,p.id,foreign.id);     // another organization's customer
  await link(404,other.access,p.id,foreign.id); // another organization's project
  await link(200,a,p.id,null);
  for(const [kind,id] of [['projects',p.id],['customers',c.id]]){
   await ok(200,'PATCH',`/${kind}/${id}`,a,{name:'renamed'});
   await ok(200,'DELETE',`/${kind}/${id}`,a);
   await ok(404,'PATCH',`/${kind}/999999`,a,{name:'x'});
   await ok(404,'DELETE',`/${kind}/999999`,a);
  }
  await ok(200,'GET','/usage',a);
  await ok(403,'GET','/analytics',a);                 // Free plan
  await ok(403,'GET','/analytics',m.access);
  await db.query("UPDATE orgs SET plan='Professional' WHERE id=$1",[me.org_id]);
  const live=await ok(201,'POST','/projects',a,{name:'live'});
  await ok(201,'POST','/tasks',a,{project_id:live.id,title:'late',due:'2020-01-01'});
  const stats=await ok(200,'GET','/analytics',a);
  assert.strictEqual(stats.overdue,1);
  assert.deepStrictEqual(stats.status,[{status:'To Do',count:1}]);
  await db.query("UPDATE orgs SET plan='Free' WHERE id=$1",[me.org_id]);
  await ok(200,'GET','/audit',a);
  const invites=await ok(200,'GET',`/audit?action=INVITE&actor=${me.id}`,a);
  assert.ok(invites.length&&invites.every(x=>x.action==='INVITE'&&x.actor_id===me.id));
  assert.strictEqual((await ok(200,'GET','/audit?page=2',a)).length,0);
  await ok(400,'GET','/audit?actor=abc',a);
  await ok(503,'POST','/billing/plan',a,{plan:'Starter'});
  await ok(400,'POST','/billing/plan',a,{plan:'Gold'});
 });

 await t.test('monthly API limit',async()=>{
  await db.query('UPDATE usage SET calls=100000 WHERE org_id=$1',[me.org_id]);
  await ok(429,'GET','/projects',o.access);
  await db.query('UPDATE usage SET calls=0 WHERE org_id=$1',[me.org_id]);
  await ok(200,'POST','/auth/logout',o.access);
  await ok(401,'GET','/me',o.access);
 });

 // fake Stripe: no network, real database
 await t.test('billing: upgrade, change, cancel, expire',async()=>{
  const x=await signup(),u=await ok(200,'GET','/me',x.access);
  const sub={id:'sub_'+Date.now(),status:'active',cancel_at_period_end:false,metadata:{org_id:String(u.org_id),user_id:String(u.id),plan:'Starter'},items:{data:[{id:'si_1'}]}};
  const stripe={products:{create:async()=>{}},checkout:{sessions:{create:async()=>({url:'https://checkout.test'})}},
   subscriptions:{retrieve:async()=>sub,update:async(id,c)=>{Object.assign(sub,{cancel_at_period_end:c.cancel_at_period_end,metadata:c.metadata||sub.metadata})}}};
  const org=async()=>(await db.query('SELECT plan,sub_status FROM orgs WHERE id=$1',[u.org_id])).rows[0];
  const change=plan=>billing.changePlan(prisma,stripe,u,plan,base);
  await assert.rejects(change('Free'),{status:400});
  assert.ok((await change('Starter')).url);
  await billing.sync(prisma,stripe,sub.id);
  assert.deepStrictEqual(await org(),{plan:'Starter',sub_status:'ACTIVE'});
  await change('Professional');
  assert.strictEqual((await org()).plan,'Professional');
  await change('Free');
  assert.strictEqual((await org()).sub_status,'CANCELLED');
  sub.status='canceled';
  await billing.sync(prisma,stripe,sub.id);
  assert.deepStrictEqual(await org(),{plan:'Free',sub_status:'EXPIRED'});
  stripe.invoices={list:async()=>({data:[{created:1700000000,amount_paid:49900,currency:'inr',status:'paid',hosted_invoice_url:'https://invoice.test'}]})};
  await db.query('UPDATE orgs SET stripe_customer=$1 WHERE id=$2',['cus_1',u.org_id]);
  const h=await billing.history(prisma,stripe,u.org_id);
  assert.strictEqual(h.payments[0].amount,499);
  assert.ok(h.changes.length>=3);
  await ok(200,'GET','/billing/history',x.access);
 });

 await t.test('webhook signature and events',async()=>{
  const express=require('express'),Stripe=require('stripe'),real=new Stripe('sk_test_dummy');
  process.env.STRIPE_WEBHOOK_SECRET='whsec_test';
  let broken=false;
  const fake={webhooks:real.webhooks,subscriptions:{retrieve:async()=>{if(broken) throw new Error('down');return {metadata:{}}}}};
  const w=express();w.post('/hook',billing.webhook(prisma,fake));
  const s=w.listen(0);
  const send=async(event,signature)=>{const payload=JSON.stringify(event);
   return (await fetch(`http://localhost:${s.address().port}/hook`,{method:'POST',headers:{'Content-Type':'application/json',
    'stripe-signature':signature||real.webhooks.generateTestHeaderString({payload,secret:'whsec_test'})},body:payload})).status};
  try{
   const done={type:'checkout.session.completed',data:{object:{subscription:'sub_1'}}};
   assert.strictEqual(await send(done),200);
   assert.strictEqual(await send({type:'customer.subscription.updated',data:{object:{id:'sub_1'}}}),200);
   assert.strictEqual(await send(done,'t=1,v1=bad'),400);
   broken=true;
   assert.strictEqual(await send(done),500);
  }finally{s.close();delete process.env.STRIPE_WEBHOOK_SECRET}
 });
});
