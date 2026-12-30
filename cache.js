// Redis: API usage counters, shared login rate limit and one scheduled job.
// Without REDIS_URL the app keeps using Postgres only (e.g. the current cloud deploy).
const url=process.env.REDIS_URL;
const month=()=>new Date().toISOString().slice(0,7);
let redis=null;
if(url){const Redis=require('ioredis');redis=new Redis(url,{maxRetriesPerRequest:2});redis.on('error',e=>console.error('Redis:',e.message))}

// count one API call; a new key starts from the total already saved in Postgres
async function hit(db,org){const m=month(),key=`usage:${m}:${org}`;
 if(!await redis.exists(key)){const r=await db.query('SELECT calls FROM usage WHERE org_id=$1 AND month=$2',[org,m]);
  await redis.set(key,r.rows[0]?.calls||0,'EX',40*86400,'NX')}
 return redis.incr(key)}

// save counters to Postgres; finished months are saved one last time and then cleared (monthly reset)
async function syncUsage(db){const now=month();
 for await (const keys of redis.scanStream({match:'usage:*'}))
  for(const key of keys){const [,m,org]=key.split(':'),calls=await redis.get(key);
   if(calls===null) continue;
   await db.query(`INSERT INTO usage SELECT id,$2,$3 FROM orgs WHERE id=$1
    ON CONFLICT(org_id,month) DO UPDATE SET calls=GREATEST(usage.calls,EXCLUDED.calls)`,[org,m,calls]);
   if(m<now) await redis.del(key)}}

async function startJobs(db){if(!url) return;
 const {Queue,Worker}=require('bullmq'),connection={url,maxRetriesPerRequest:null};
 const queue=new Queue('usage',{connection});
 await queue.upsertJobScheduler('sync-usage',{every:5*60e3});
 new Worker('usage',()=>syncUsage(db),{connection}).on('failed',(j,e)=>console.error('Usage sync:',e.message))}

const limiterStore=()=>{if(!redis) return undefined;const {RedisStore}=require('rate-limit-redis');
 return new RedisStore({sendCommand:(...a)=>redis.call(...a),prefix:'login:'})};
module.exports={redis,hit,syncUsage,startJobs,limiterStore};
