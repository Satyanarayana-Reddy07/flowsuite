// Redis: API usage counters, shared login rate limit and one scheduled job.
// Without REDIS_URL the app keeps using Postgres only (e.g. the current cloud deploy).
import Redis from 'ioredis';
import { Queue, Worker } from 'bullmq';
import { RedisStore, RedisReply } from 'rate-limit-redis';
import { Database } from './types';

const url = process.env.REDIS_URL;
const month = () => new Date().toISOString().slice(0, 7);
const redis = url ? new Redis(url, { maxRetriesPerRequest: 2 }) : null;
redis?.on('error', (e) => console.error('Redis:', e.message));

// count one API call; a new key starts from the total already saved in Postgres
async function hit(db: Database, org: number) {
  const r_ = redis!; // callers check that Redis is configured
  const m = month(),
    key = `usage:${m}:${org}`;
  if (!(await r_.exists(key))) {
    const row = await db.usage.findUnique({ where: { org_id_month: { org_id: org, month: m } } });
    await r_.set(key, row?.calls || 0, 'EX', 40 * 86400, 'NX');
  }
  return r_.incr(key);
}

// save counters to Postgres; finished months are saved one last time and then cleared (monthly reset)
async function syncUsage(db: Database) {
  if (!redis) return;
  const now = month();
  for await (const keys of redis.scanStream({ match: 'usage:*' }))
    for (const key of keys) {
      const [, m, org] = key.split(':'),
        calls = await redis.get(key);
      if (calls === null) continue;
      await db.$executeRaw`
        INSERT INTO usage SELECT id,${m},${Number(calls)}::int FROM orgs WHERE id=${Number(org)}::int
        ON CONFLICT(org_id,month) DO UPDATE SET calls=GREATEST(usage.calls,EXCLUDED.calls)`;
      if (m < now) await redis.del(key);
    }
}

async function startJobs(db: Database) {
  if (!url) return;
  const connection = { url, maxRetriesPerRequest: null };
  const queue = new Queue('usage', { connection });
  await queue.upsertJobScheduler('sync-usage', { every: 5 * 60e3 });
  new Worker('usage', () => syncUsage(db), { connection }).on('failed', (j, e) =>
    console.error('Usage sync:', e.message),
  );
}

const limiterStore = () => {
  if (!redis) return undefined;
  return new RedisStore({
    sendCommand: (cmd: string, ...args: string[]) => redis.call(cmd, ...args) as Promise<RedisReply>,
    prefix: 'login:',
  });
};
export { redis, hit, syncUsage, startJobs, limiterStore };
