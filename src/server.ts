import express, { NextFunction, Request, RequestHandler, Response } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import rateLimit from 'express-rate-limit';
import { Pool, PoolClient } from 'pg';
import * as billing from './billing';
import * as cache from './cache';
import { PrismaClient } from '@prisma/client';
import { AppError, Connection, Role, User, fail } from './types';
const db = new Pool({ connectionString: process.env.DATABASE_URL });
// queries are moving to Prisma in stages; pg remains for the ones not yet moved
const prisma = new PrismaClient();
if (!process.env.JWT_SECRET || !process.env.REFRESH_SECRET) throw new Error('JWT_SECRET and REFRESH_SECRET required');
const AS = process.env.JWT_SECRET,
  RS = process.env.REFRESH_SECRET!;
const stripe = billing.client();
const app = express();
app.set('trust proxy', 1);
app.post('/api/billing/webhook', billing.webhook(db, stripe));
app.use(express.json());
app.use(express.static('public'));
const h =
  (f: (req: Request, res: Response) => Promise<unknown>): RequestHandler =>
  (req, res, next) =>
    void f(req, res).catch(next);
// rows are untyped here; Prisma replaces these queries with typed models
const q = async (sql: string, p: unknown[] = [], c: Connection = db): Promise<any[]> => (await c.query(sql, p)).rows;
const str = (v: unknown, n: string): string =>
  typeof v === 'string' && v.trim() && v.length <= 200
    ? v.trim()
    : fail(400, n + ' is required', 'VALIDATION');
const mail = (v: unknown) => str(v, 'email').toLowerCase();
const newMail = (v: unknown) => {
  const e = mail(v);
  return /^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/.test(e) ? e : fail(400, 'Enter a valid email', 'VALIDATION');
};
const pwd = (v: unknown): string =>
  typeof v === 'string' && v.length >= 8 && v.length <= 72
    ? v
    : fail(400, 'Password must be 8-72 characters', 'VALIDATION');
const sha = (v: string) => crypto.createHash('sha256').update(v).digest('hex');
const tokens = (u: Pick<User, 'id' | 'tv'>) => ({
  access: jwt.sign({ id: u.id, tv: u.tv }, AS, { expiresIn: '15m' }),
  refresh: jwt.sign({ id: u.id, tv: u.tv }, RS, { expiresIn: '7d' }),
});
const audit = (c: Connection, u: Pick<User, 'id' | 'org_id'>, action: string, target: unknown) =>
  c.query('INSERT INTO audit_logs(org_id,actor_id,action,target) VALUES($1,$2,$3,$4)', [
    u.org_id,
    u.id,
    action,
    String(target),
  ]);
async function tx<T>(f: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await db.connect();
  try {
    await c.query('BEGIN');
    const r = await f(c);
    await c.query('COMMIT');
    return r;
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
}
const toId = (v: string): number => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 && n <= 2147483647 ? n : fail(400, 'Invalid input', 'VALIDATION');
};
// org row lock: parallel requests cannot cross a limit
const lockPlan = async (c: Connection, org: number) =>
  (
    await q('SELECT p.* FROM orgs o JOIN plans p ON p.name=o.plan WHERE o.id=$1 FOR UPDATE OF o', [org], c)
  )[0];
const count = async (c: Connection, sql: string, org: number) => Number((await q(sql, [org], c))[0].count);

app.post(
  '/api/auth/register',
  h(async (req, res) => {
    const b = req.body,
      name = str(b.name, 'name'),
      email = newMail(b.email);
    const hash = await bcrypt.hash(pwd(b.password), 10);
    const u = await tx(async (c) => {
      const [o] = await q(
        'INSERT INTO orgs(name) VALUES($1) RETURNING id',
        [str(b.organization, 'organization')],
        c,
      );
      return (
        await q(
          "INSERT INTO users(org_id,name,email,pass,role) VALUES($1,$2,$3,$4,'Owner') RETURNING *",
          [o.id, name, email, hash],
          c,
        )
      )[0];
    });
    res.status(201).json(tokens(u));
  }),
);
app.post(
  '/api/auth/login',
  rateLimit({
    windowMs: 15 * 60e3,
    store: cache.limiterStore(),
    limit: 10,
    keyGenerator: (r) => String(r.body.email).toLowerCase(),
    skipSuccessfulRequests: true,
  }),
  h(async (req, res) => {
    const [u] = await q('SELECT * FROM users WHERE email=$1', [mail(req.body.email)]);
    if (!u || !(await bcrypt.compare(String(req.body.password), u.pass)))
      fail(401, 'Wrong email or password');
    res.json(tokens(u));
  }),
);
const load = async (token: string, secret: string): Promise<User> => {
  let d: { id: number; tv: number };
  try {
    d = jwt.verify(token, secret) as { id: number; tv: number };
  } catch {
    fail(401, 'Invalid or expired token');
  }
  return (
    (await q('SELECT id,org_id,name,role,tv FROM users WHERE id=$1 AND tv=$2', [d.id, d.tv]))[0] ||
    fail(401, 'Session ended')
  );
};
app.post(
  '/api/auth/refresh',
  h(async (req, res) => res.json(tokens(await load(req.body.refresh, RS)))),
);
app.post(
  '/api/invites/accept',
  h(async (req, res) => {
    const b = req.body,
      name = str(b.name, 'name'),
      hash = await bcrypt.hash(pwd(b.password), 10);
    const u = await tx(async (c) => {
      const [i] = await q('DELETE FROM invites WHERE token=$1 RETURNING *', [str(b.token, 'token')], c);
      if (!i) fail(404, 'Invite not found');
      const p = await lockPlan(c, i.org_id);
      if ((await count(c, 'SELECT count(*) FROM users WHERE org_id=$1', i.org_id)) >= p.seats)
        fail(403, 'Seat limit reached. Ask the Owner to upgrade.', 'PLAN_LIMIT');
      const [n] = await q(
        'INSERT INTO users(org_id,name,email,pass,role) VALUES($1,$2,$3,$4,$5) RETURNING *',
        [i.org_id, name, i.email, hash, i.role],
        c,
      );
      await audit(c, n, 'INVITE_ACCEPTED', n.email);
      return n;
    });
    res.status(201).json(tokens(u));
  }),
);

app.post(
  '/api/password/reset',
  h(async (req, res) => {
    const b = req.body,
      token = str(b.token, 'token'),
      hash = await bcrypt.hash(pwd(b.password), 10);
    await tx(async (c) => {
      const [r] = await q(
        'DELETE FROM resets WHERE token=$1 AND expires>now() RETURNING user_id',
        [sha(token)],
        c,
      );
      if (!r) fail(404, 'Reset token is invalid or expired');
      // tv+1 ends every old session
      const [u] = await q(
        'UPDATE users SET pass=$1,tv=tv+1 WHERE id=$2 RETURNING id,org_id',
        [hash, r.user_id],
        c,
      );
      await audit(c, u, 'PASSWORD_RESET', u.id);
    });
    res.json({ ok: true });
  }),
);

// everything below needs a login; role is read from DB on every request
app.use('/api', async (req, res, next) => {
  try {
    req.u = await load((req.headers.authorization || '').slice(7), AS);
    if (!/^\/(usage|billing|auth)/.test(req.path)) {
      const calls = cache.redis
        ? await cache.hit(db, req.u.org_id)
        : (
            await q(
              `INSERT INTO usage VALUES($1,to_char(now(),'YYYY-MM'),1) ON CONFLICT(org_id,month) DO UPDATE SET calls=usage.calls+1 RETURNING calls`,
              [req.u.org_id],
            )
          )[0].calls;
      const [p] = await q('SELECT p.api FROM orgs o JOIN plans p ON p.name=o.plan WHERE o.id=$1', [
        req.u.org_id,
      ]);
      if (calls > p.api) fail(429, 'Monthly API limit reached. Upgrade your plan.', 'PLAN_LIMIT');
    }
    next();
  } catch (e) {
    next(e);
  }
});
const allow =
  (...roles: Role[]): RequestHandler =>
  (req, res, next) =>
    roles.includes(req.u.role)
      ? next()
      : next(new AppError(403, 'Your role cannot do this', 'FORBIDDEN'));
const staff = allow('Owner', 'Admin', 'Manager'),
  admins = allow('Owner', 'Admin'),
  owner = allow('Owner');
const page = (req: Request) => [50, (Math.max(1, parseInt(String(req.query.page)) || 1) - 1) * 50];

app.post(
  '/api/auth/logout',
  h(async (req, res) => {
    await q('UPDATE users SET tv=tv+1 WHERE id=$1', [req.u.id]);
    res.json({ ok: true });
  }),
);
app.get('/api/me', (req, res) => res.json(req.u));
app.get(
  '/api/members',
  staff,
  h(async (req, res) =>
    res.json(
      await prisma.user.findMany({
        where: { org_id: req.u.org_id },
        select: { id: true, name: true, email: true, role: true },
        orderBy: { id: 'asc' },
      }),
    ),
  ),
);
app.post(
  '/api/invites',
  admins,
  h(async (req, res) => {
    const email = newMail(req.body.email),
      role = req.body.role || 'Member',
      org = req.u.org_id;
    if (!['Admin', 'Manager', 'Member'].includes(role)) fail(400, 'Invalid role');
    const token = crypto.randomBytes(24).toString('hex');
    await tx(async (c) => {
      const p = await lockPlan(c, org);
      if ((await q('SELECT 1 FROM users WHERE email=$1', [email], c)).length)
        fail(409, 'Email already in use', 'CONFLICT');
      const used = await count(
        c,
        'SELECT (SELECT count(*) FROM users WHERE org_id=$1)+(SELECT count(*) FROM invites WHERE org_id=$1) AS count',
        org,
      );
      if (used >= p.seats)
        fail(
          403,
          `${p.name} plan allows ${p.seats} seats. Upgrade to Starter or Professional.`,
          'PLAN_LIMIT',
        );
      await c.query('INSERT INTO invites VALUES($1,$2,$3,$4)', [token, org, email, role]);
      await audit(c, req.u, 'INVITE', email);
    });
    res.status(201).json({ token });
  }),
);
app.patch(
  '/api/members/:id',
  owner,
  h(async (req, res) => {
    const role = req.body.role;
    if (!['Admin', 'Manager', 'Member'].includes(role) || +req.params.id === req.u.id)
      fail(400, 'Invalid change');
    const r = await prisma.user.updateMany({
      where: { id: toId(req.params.id), org_id: req.u.org_id },
      data: { role },
    });
    if (!r.count) fail(404, 'Member not found');
    await audit(db, req.u, 'ROLE_CHANGE', req.params.id + ' -> ' + role);
    res.json({ ok: true });
  }),
);
app.delete(
  '/api/members/:id',
  owner,
  h(async (req, res) => {
    if (+req.params.id === req.u.id) fail(400, 'Owner cannot remove self');
    const r = await prisma.user.deleteMany({ where: { id: toId(req.params.id), org_id: req.u.org_id } });
    if (!r.count) fail(404, 'Member not found');
    await audit(db, req.u, 'REMOVE', req.params.id);
    res.json({ ok: true });
  }),
);

// Owner can reset any other member; Admin only Managers and Members (no taking over higher accounts)
app.post(
  '/api/members/:id/reset',
  admins,
  h(async (req, res) => {
    const id = +req.params.id;
    const [t] = await q('SELECT id,role FROM users WHERE id=$1 AND org_id=$2', [id, req.u.org_id]);
    if (!t) fail(404, 'Member not found');
    if (t.id === req.u.id || (req.u.role === 'Admin' && !['Manager', 'Member'].includes(t.role)))
      fail(403, 'Your role cannot do this', 'FORBIDDEN');
    const token = crypto.randomBytes(24).toString('hex');
    await tx(async (c) => {
      await c.query('DELETE FROM resets WHERE user_id=$1', [id]);
      await c.query("INSERT INTO resets VALUES($1,$2,now()+interval '1 hour')", [sha(token), id]);
      await audit(c, req.u, 'PASSWORD_RESET_ISSUED', id);
    });
    res.status(201).json({ token });
  }),
);

app.get(
  '/api/projects',
  h(async (req, res) => {
    const mine = req.u.role === 'Member';
    res.json(
      await q(
        `SELECT id,name,(SELECT c.id FROM customers c WHERE c.id=p.customer_id AND NOT c.archived) AS customer_id FROM projects p WHERE org_id=$1 AND NOT archived ${mine ? 'AND EXISTS(SELECT 1 FROM tasks t WHERE t.project_id=p.id AND t.assignee_id=$4)' : ''} ORDER BY id LIMIT $2 OFFSET $3`,
        [req.u.org_id, ...page(req), ...(mine ? [req.u.id] : [])],
      ),
    );
  }),
);
app.post(
  '/api/projects',
  staff,
  h(async (req, res) => {
    const name = str(req.body.name, 'name');
    const r = await tx(async (c) => {
      const p = await lockPlan(c, req.u.org_id);
      if (
        p.projects !== null &&
        (await count(c, 'SELECT count(*) FROM projects WHERE org_id=$1 AND NOT archived', req.u.org_id)) >=
          p.projects
      )
        fail(403, `${p.name} plan allows ${p.projects} projects. Upgrade your plan.`, 'PLAN_LIMIT');
      return (
        await q('INSERT INTO projects(org_id,name) VALUES($1,$2) RETURNING id,name', [req.u.org_id, name], c)
      )[0];
    });
    res.status(201).json(r);
  }),
);
// link or unlink (customer_id null); both rows must belong to the caller's organization
app.patch(
  '/api/projects/:id/customer',
  staff,
  h(async (req, res) => {
    const cid = req.body.customer_id ? +req.body.customer_id : null,
      org = req.u.org_id;
    if (
      cid !== null &&
      !(await q('SELECT 1 FROM customers WHERE id=$1 AND org_id=$2 AND NOT archived', [cid, org])).length
    )
      fail(404, 'Customer not found');
    const r = await q(
      'UPDATE projects SET customer_id=$1 WHERE id=$2 AND org_id=$3 AND NOT archived RETURNING id,customer_id',
      [cid, +req.params.id, org],
    );
    if (!r.length) fail(404, 'Project not found');
    await audit(db, req.u, 'PROJECT_CUSTOMER', req.params.id + ' -> ' + (cid ?? 'none'));
    res.json(r[0]);
  }),
);
// rename and archive; org_id in the filter keeps organizations isolated
const change = (
  kind: 'projects' | 'customers',
  id: number,
  org_id: number,
  data: { name?: string; archived?: boolean },
) =>
  kind === 'projects'
    ? prisma.project.updateMany({ where: { id, org_id }, data })
    : prisma.customer.updateMany({ where: { id, org_id }, data });
for (const kind of ['projects', 'customers'] as const) {
  app.patch(
    `/api/${kind}/:id`,
    staff,
    h(async (req, res) => {
      const id = toId(req.params.id);
      const r = await change(kind, id, req.u.org_id, { name: str(req.body.name, 'name') });
      if (!r.count) fail(404, 'Not found');
      res.json({ id });
    }),
  );
  app.delete(
    `/api/${kind}/:id`,
    staff,
    h(async (req, res) => {
      const r = await change(kind, toId(req.params.id), req.u.org_id, { archived: true });
      if (!r.count) fail(404, 'Not found');
      res.json({ ok: true });
    }),
  );
}
app.get(
  '/api/customers',
  staff,
  h(async (req, res) => {
    const [take, skip] = page(req);
    res.json(
      await prisma.customer.findMany({
        where: { org_id: req.u.org_id, archived: false },
        select: { id: true, name: true, email: true },
        orderBy: { id: 'asc' },
        take,
        skip,
      }),
    );
  }),
);
app.post(
  '/api/customers',
  staff,
  h(async (req, res) =>
    res.status(201).json(
      await prisma.customer.create({
        data: {
          org_id: req.u.org_id,
          name: str(req.body.name, 'name'),
          email: req.body.email ? str(req.body.email, 'email') : null,
        },
        select: { id: true, name: true, email: true },
      }),
    ),
  ),
);

app.get(
  '/api/tasks',
  h(async (req, res) => {
    const mine = req.u.role === 'Member';
    res.json(
      await q(
        `SELECT id,project_id,title,assignee_id,status,due::text AS due FROM tasks WHERE org_id=$1 ${mine ? 'AND assignee_id=$4' : ''} ORDER BY id LIMIT $2 OFFSET $3`,
        [req.u.org_id, ...page(req), ...(mine ? [req.u.id] : [])],
      ),
    );
  }),
);
app.post(
  '/api/tasks',
  staff,
  h(async (req, res) => {
    const b = req.body,
      org = req.u.org_id;
    if (
      !(await q('SELECT 1 FROM projects WHERE id=$1 AND org_id=$2 AND NOT archived', [+b.project_id, org]))
        .length
    )
      fail(404, 'Project not found');
    if (
      b.assignee_id &&
      !(await q('SELECT 1 FROM users WHERE id=$1 AND org_id=$2', [+b.assignee_id, org])).length
    )
      fail(404, 'Assignee not found');
    res
      .status(201)
      .json(
        (
          await q(
            'INSERT INTO tasks(org_id,project_id,title,assignee_id,due) VALUES($1,$2,$3,$4,$5) RETURNING *',
            [org, +b.project_id, str(b.title, 'title'), +b.assignee_id || null, b.due || null],
          )
        )[0],
      );
  }),
);
app.patch(
  '/api/tasks/:id',
  h(async (req, res) => {
    const s = req.body.status;
    if (!['To Do', 'In Progress', 'Done'].includes(s)) fail(400, 'Invalid status');
    const mine = req.u.role === 'Member';
    const r = await q(
      `UPDATE tasks SET status=$1 WHERE id=$2 AND org_id=$3 ${mine ? 'AND assignee_id=$4' : ''} RETURNING *`,
      [s, +req.params.id, req.u.org_id, ...(mine ? [req.u.id] : [])],
    );
    if (!r.length) fail(404, 'Task not found');
    res.json(r[0]);
  }),
);

app.get(
  '/api/usage',
  admins,
  h(async (req, res) =>
    res.json(
      (
        await q(
          `SELECT o.plan,o.sub_status,p.seats,p.projects,p.analytics,
 (SELECT count(*)::int FROM users WHERE org_id=o.id) seats_used,(SELECT count(*)::int FROM projects WHERE org_id=o.id AND NOT archived) projects_used
 FROM orgs o JOIN plans p ON p.name=o.plan WHERE o.id=$1`,
          [req.u.org_id],
        )
      )[0],
    ),
  ),
);
app.post(
  '/api/billing/plan',
  owner,
  h(async (req, res) => {
    const origin =
      process.env.APP_URL || process.env.RENDER_EXTERNAL_URL || `${req.protocol}://${req.get('host')}`;
    try {
      res.json(await billing.changePlan(db, stripe, req.u, req.body.plan, origin));
    } catch (e: any) {
      if (!e.type?.startsWith('Stripe')) throw e;
      console.error(e);
      fail(502, 'Stripe error: ' + e.message, 'BILLING');
    }
  }),
);
app.get(
  '/api/billing/history',
  owner,
  h(async (req, res) => {
    try {
      res.json(await billing.history(db, stripe, req.u.org_id));
    } catch (e: any) {
      if (!e.type?.startsWith('Stripe')) throw e;
      console.error(e);
      fail(502, 'Stripe error: ' + e.message, 'BILLING');
    }
  }),
);
// named entitlement, resolved from the organization's plan row (never from the plan name)
const ENTITLEMENTS = { ADVANCED_ANALYTICS: 'analytics' } as const;
const entitled =
  (name: keyof typeof ENTITLEMENTS): RequestHandler =>
  (req, res, next) =>
  void (async () => {
    const [p] = await q('SELECT p.* FROM orgs o JOIN plans p ON p.name=o.plan WHERE o.id=$1', [req.u.org_id]);
    if (!p[ENTITLEMENTS[name]])
      fail(403, 'Your plan does not include advanced analytics. Upgrade your plan.', 'PLAN_LIMIT');
    next();
  })().catch(next);
app.get(
  '/api/analytics',
  admins,
  entitled('ADVANCED_ANALYTICS'),
  h(async (req, res) => {
    const org = [req.u.org_id];
    const live = 'FROM tasks t JOIN projects p ON p.id=t.project_id AND NOT p.archived';
    res.json({
      status: await q(
        `SELECT t.status,count(*)::int AS count ${live} WHERE t.org_id=$1 GROUP BY t.status ORDER BY t.status`,
        org,
      ),
      overdue: (
        await q(
          `SELECT count(*)::int AS count ${live} WHERE t.org_id=$1 AND t.status<>'Done' AND t.due<CURRENT_DATE`,
          org,
        )
      )[0].count,
      members: await q(
        `SELECT u.name,count(t.id) FILTER (WHERE t.status<>'Done')::int AS open,count(t.id) FILTER (WHERE t.status='Done')::int AS done
   FROM users u LEFT JOIN (SELECT t.* ${live}) t ON t.assignee_id=u.id WHERE u.org_id=$1 GROUP BY u.id ORDER BY u.id`,
        org,
      ),
    });
  }),
);
// optional filters: ?action=ROLE_CHANGE&actor=12&page=2
app.get(
  '/api/audit',
  admins,
  h(async (req, res) => {
    const { action, actor } = req.query,
      p: unknown[] = [req.u.org_id, ...page(req)];
    let where = 'a.org_id=$1';
    if (action) {
      p.push(String(action));
      where += ` AND a.action=$${p.length}`;
    }
    if (actor) {
      p.push(String(actor));
      where += ` AND a.actor_id=$${p.length}`;
    }
    res.json(
      await q(
        `SELECT a.actor_id,u.name AS actor,a.action,a.target,a.at FROM audit_logs a
  LEFT JOIN users u ON u.id=a.actor_id AND u.org_id=a.org_id WHERE ${where} ORDER BY a.id DESC LIMIT $2 OFFSET $3`,
        p,
      ),
    );
  }),
);
app.use((e: any, _req: Request, res: Response, _next: NextFunction) => {
  const bad = ['22P02', '22007', '22008'].includes(e.code);
  const status = e.code === '23505' ? 409 : bad ? 400 : e.status || 500;
  if (status === 500) console.error(e);
  res
    .status(status)
    .json({
      error: {
        code: e.code || 'ERROR',
        message:
          e.code === '23505'
            ? 'Email already in use'
            : bad
              ? 'Invalid input'
              : status === 500
                ? 'Server error'
                : e.message,
        status,
      },
    });
});
// cloud databases start empty: create the tables once, then add billing columns to older databases
async function migrate() {
  if (!(await q("SELECT to_regclass('orgs') AS t"))[0].t)
    await db.query(fs.readFileSync(path.join(__dirname, '../schema.sql'), 'utf8'));
  await db.query(
    'ALTER TABLE orgs ADD COLUMN IF NOT EXISTS stripe_sub text, ADD COLUMN IF NOT EXISTS sub_status text, ADD COLUMN IF NOT EXISTS stripe_customer text',
  );
  await db.query('ALTER TABLE projects ADD COLUMN IF NOT EXISTS customer_id int REFERENCES customers');
  await db.query(
    'CREATE TABLE IF NOT EXISTS resets(token text PRIMARY KEY, user_id int NOT NULL REFERENCES users ON DELETE CASCADE, expires timestamptz NOT NULL)',
  );
}
// started directly: run the server. required by tests: only export it
if (require.main === module)
  migrate()
    .then(() => cache.startJobs(db))
    .then(() => app.listen(process.env.PORT || 3000, () => console.log('FlowSuite running')))
    .catch((e) => {
      console.error(e);
      process.exit(1);
    });
export { app, db, migrate };
