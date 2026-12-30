const test=require('node:test'),assert=require('node:assert');
const base=process.env.BASE_URL||'http://localhost:3000';
test('unsigned webhook cannot change a plan',async()=>{
 const r=await fetch(base+'/api/billing/webhook',{method:'POST',headers:{'Content-Type':'application/json','stripe-signature':'t=1,v1=fake'},
  body:JSON.stringify({type:'checkout.session.completed',data:{object:{subscription:'sub_fake'}}})});
 assert.ok([400,503].includes(r.status),'got '+r.status)});
