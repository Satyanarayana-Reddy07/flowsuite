import express, { NextFunction, Request, RequestHandler, Response } from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import { execFileSync } from 'child_process';
import path from 'path';
import rateLimit from 'express-rate-limit';
import * as billing from './billing';
import * as cache from './cache';
import { Prisma, PrismaClient } from '@prisma/client';
import { AppError, Role, User, fail } from './types';
import { sendReset } from './mail';
const prisma = new PrismaClient();
if (!process.env.JWT_SECRET || !process.env.REFRESH_SECRET) throw new Error('JWT_SECRET and REFRESH_SECRET required');
const AS = process.env.JWT_SECRET,
  RS = process.env.REFRESH_SECRET!;
const stripe = billing.client();
const app = express();
app.set('trust proxy', 1);
app.post('/api/billing/webhook', billing.webhook(prisma, stripe));
app.use(express.json());
app.use(express.static('public'));
// React routes such as /invite are resolved in the browser
app.get(/^\/(?!api\/).*/, (_req, res) => res.sendFile(path.join(__dirname, '../public/index.html')));
const h =
  (f: (req: Request, res: Response) => Promise<unknown>): RequestHandler =>
  (req, res, next) =>
    void f(req, res).catch(next);
type Tx = Prisma.TransactionClient;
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
const toId = (v: unknown): number => {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 && n <= 2147483647 ? n : fail(400, 'Invalid input', 'VALIDATION');
};
const toDate = (v: unknown): Date => {
  const d = new Date(String(v) + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v
    ? d
    : fail(400, 'Invalid input', 'VALIDATION');
};
const taskOut = <T extends { due: Date | null }>(t: T) => ({
  ...t,
  due: t.due ? t.due.toISOString().slice(0, 10) : null,
});
const sha = (v: string) => crypto.createHash('sha256').update(v).digest('hex');
const tokens = (u: Pick<User, 'id' | 'tv'>) => ({
  access: jwt.sign({ id: u.id, tv: u.tv }, AS, { expiresIn: '15m' }),
  refresh: jwt.sign({ id: u.id, tv: u.tv }, RS, { expiresIn: '7d' }),
});
const audit = (c: Tx, u: Pick<User, 'id' | 'org_id'>, action: string, target: unknown) =>
  c.auditLog.create({ data: { org_id: u.org_id, actor_id: u.id, action, target: String(target) } });
const planOf = async (c: Tx, org: number) => {
  const o = await c.org.findUniqueOrThrow({ where: { id: org } });
  return c.plan.findUniqueOrThrow({ where: { name: o.plan } });
};
// org row lock: parallel requests cannot cross a limit
const lockPlan = async (c: Tx, org: number) => {
  await c.$queryRaw`SELECT id FROM orgs WHERE id=${org} FOR UPDATE`;
  return planOf(c, org);
};

app.post(
  '/api/auth/register',
  h(async (req, res) => {
    const b = req.body,
      name = str(b.name, 'name'),
      email = newMail(b.email);
    const hash = await bcrypt.hash(pwd(b.password), 10);
    const organization = str(b.organization, 'organization');
    const u = await prisma.$transaction(async (c) => {
      const o = await c.org.create({ data: { name: organization } });
      return c.user.create({ data: { org_id: o.id, name, email, pass: hash, role: 'Owner' } });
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
    const u = await prisma.user.findUnique({ where: { email: mail(req.body.email) } });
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
  const u = await prisma.user.findFirst({
    where: { id: d.id, tv: d.tv },
    select: { id: true, org_id: true, name: true, role: true, tv: true },
  });
  return u ? (u as User) : fail(401, 'Session ended');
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
      hash = await bcrypt.hash(pwd(b.password), 10),
      token = str(b.token, 'token');
    const u = await prisma.$transaction(async (c) => {
      const i = await c.invite.findUnique({ where: { token } });
      // deleteMany count makes the invite single-use even with parallel requests
      if (!i || !(await c.invite.deleteMany({ where: { token } })).count) fail(404, 'Invite not found');
      const p = await lockPlan(c, i.org_id);
      if ((await c.user.count({ where: { org_id: i.org_id } })) >= p.seats!)
        fail(403, 'Seat limit reached. Ask the Owner to upgrade.', 'PLAN_LIMIT');
      const n = await c.user.create({
        data: { org_id: i.org_id, name, email: i.email, pass: hash, role: i.role },
      });
      await audit(c, n, 'INVITE_ACCEPTED', n.email);
      return n;
    });
    res.status(201).json(tokens(u));
  }),
);

// same answer whether or not the account exists, so emails cannot be probed
app.post(
  '/api/password/forgot',
  rateLimit({
    windowMs: 60 * 60e3,
    store: cache.limiterStore(),
    limit: 5,
    keyGenerator: (r) => 'forgot:' + String(r.body.email).toLowerCase(),
  }),
  h(async (req, res) => {
    const u = await prisma.user.findUnique({ where: { email: mail(req.body.email) } });
    if (u) {
      const token = crypto.randomBytes(24).toString('hex');
      await prisma.$transaction(async (c) => {
        await c.reset.create({ data: { token: sha(token), user_id: u.id, expires: new Date(Date.now() + 3600e3) } });
        await audit(c, u, 'PASSWORD_RESET_REQUESTED', u.id);
      });
      // the link uses our configured address, never the request's Host header
      const base = process.env.APP_URL || process.env.RENDER_EXTERNAL_URL || 'http://localhost:3000';
      // not awaited: response time must not reveal whether the account exists
      sendReset(u.email, `${base}/reset?token=${token}`).catch((e) => console.error(e));
    }
    res.json({ message: 'If that email has an account, a reset link has been sent.' });
  }),
);
app.post(
  '/api/password/reset',
  h(async (req, res) => {
    const b = req.body,
      token = sha(str(b.token, 'token')),
      hash = await bcrypt.hash(pwd(b.password), 10);
    await prisma.$transaction(async (c) => {
      const r = await c.reset.findFirst({ where: { token, expires: { gt: new Date() } } });
      if (!r || !(await c.reset.deleteMany({ where: { token } })).count)
        fail(404, 'Reset token is invalid or expired');
      // tv+1 ends every old session
      const u = await c.user.update({ where: { id: r.user_id }, data: { pass: hash, tv: { increment: 1 } } });
      await c.reset.deleteMany({ where: { user_id: u.id } }); // other links stop working too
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
        ? await cache.hit(prisma, req.u.org_id)
        : (
            await prisma.$queryRaw<{ calls: number }[]>`
              INSERT INTO usage VALUES(${req.u.org_id}::int,to_char(now(),'YYYY-MM'),1)
              ON CONFLICT(org_id,month) DO UPDATE SET calls=usage.calls+1 RETURNING calls`
          )[0].calls;
      const p = await planOf(prisma, req.u.org_id);
      if (calls > p.api!) fail(429, 'Monthly API limit reached. Upgrade your plan.', 'PLAN_LIMIT');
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
    await prisma.user.update({ where: { id: req.u.id }, data: { tv: { increment: 1 } } });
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
    await prisma.$transaction(async (c) => {
      const p = await lockPlan(c, org);
      if (await c.user.findUnique({ where: { email } })) fail(409, 'Email already in use', 'CONFLICT');
      const used =
        (await c.user.count({ where: { org_id: org } })) + (await c.invite.count({ where: { org_id: org } }));
      if (used >= p.seats!)
        fail(
          403,
          `${p.name} plan allows ${p.seats} seats. Upgrade to Starter or Professional.`,
          'PLAN_LIMIT',
        );
      await c.invite.create({ data: { token, org_id: org, email, role } });
      await audit(c, req.u, 'INVITE', email);
    });
    res.status(201).json({ token });
  }),
);
// pending invites hold a seat, so they must be visible (to copy the link again) and cancellable
app.get(
  '/api/invites',
  admins,
  h(async (req, res) => {
    res.json(
      await prisma.invite.findMany({
        where: { org_id: req.u.org_id },
        select: { email: true, role: true, token: true },
        orderBy: { email: 'asc' },
      }),
    );
  }),
);
app.delete(
  '/api/invites/:email',
  admins,
  h(async (req, res) => {
    const email = String(req.params.email);
    const r = await prisma.invite.deleteMany({ where: { email, org_id: req.u.org_id } });
    if (!r.count) fail(404, 'Invite not found');
    await audit(prisma, req.u, 'INVITE_CANCEL', email);
    res.json({ ok: true });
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
    await audit(prisma, req.u, 'ROLE_CHANGE', req.params.id + ' -> ' + role);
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
    await audit(prisma, req.u, 'REMOVE', req.params.id);
    res.json({ ok: true });
  }),
);

// Owner can reset any other member; Admin only Managers and Members (no taking over higher accounts)
app.post(
  '/api/members/:id/reset',
  admins,
  h(async (req, res) => {
    const id = toId(req.params.id);
    const t = await prisma.user.findFirst({ where: { id, org_id: req.u.org_id } });
    if (!t) fail(404, 'Member not found');
    if (t.id === req.u.id || (req.u.role === 'Admin' && !['Manager', 'Member'].includes(t.role)))
      fail(403, 'Your role cannot do this', 'FORBIDDEN');
    const token = crypto.randomBytes(24).toString('hex');
    await prisma.$transaction(async (c) => {
      await c.reset.deleteMany({ where: { user_id: id } });
      await c.reset.create({ data: { token: sha(token), user_id: id, expires: new Date(Date.now() + 3600e3) } });
      await audit(c, req.u, 'PASSWORD_RESET_ISSUED', id);
    });
    res.status(201).json({ token });
  }),
);

app.get(
  '/api/projects',
  h(async (req, res) => {
    const [take, skip] = page(req),
      org_id = req.u.org_id;
    let ids: number[] | undefined;
    if (req.u.role === 'Member') {
      const mine = await prisma.task.findMany({
        where: { org_id, assignee_id: req.u.id },
        select: { project_id: true },
      });
      ids = mine.map((t) => t.project_id);
    }
    const rows = await prisma.project.findMany({
      where: { org_id, archived: false, ...(ids ? { id: { in: ids } } : {}) },
      orderBy: { id: 'asc' },
      take,
      skip,
    });
    // an archived customer is not shown on its projects
    const live = await prisma.customer.findMany({ where: { org_id, archived: false }, select: { id: true } });
    const shown = new Set(live.map((c) => c.id));
    res.json(
      rows.map((p) => ({
        id: p.id,
        name: p.name,
        customer_id: p.customer_id && shown.has(p.customer_id) ? p.customer_id : null,
      })),
    );
  }),
);
app.post(
  '/api/projects',
  staff,
  h(async (req, res) => {
    const name = str(req.body.name, 'name'),
      org_id = req.u.org_id;
    const r = await prisma.$transaction(async (c) => {
      const p = await lockPlan(c, org_id);
      if (p.projects !== null && (await c.project.count({ where: { org_id, archived: false } })) >= p.projects)
        fail(403, `${p.name} plan allows ${p.projects} projects. Upgrade your plan.`, 'PLAN_LIMIT');
      return c.project.create({ data: { org_id, name }, select: { id: true, name: true } });
    });
    res.status(201).json(r);
  }),
);
// link or unlink (customer_id null); both rows must belong to the caller's organization
app.patch(
  '/api/projects/:id/customer',
  staff,
  h(async (req, res) => {
    const id = toId(req.params.id),
      cid = req.body.customer_id ? toId(req.body.customer_id) : null,
      org_id = req.u.org_id;
    if (cid !== null && !(await prisma.customer.findFirst({ where: { id: cid, org_id, archived: false } })))
      fail(404, 'Customer not found');
    const r = await prisma.project.updateMany({
      where: { id, org_id, archived: false },
      data: { customer_id: cid },
    });
    if (!r.count) fail(404, 'Project not found');
    await audit(prisma, req.u, 'PROJECT_CUSTOMER', id + ' -> ' + (cid ?? 'none'));
    res.json({ id, customer_id: cid });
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
    const [take, skip] = page(req);
    const rows = await prisma.task.findMany({
      where: { org_id: req.u.org_id, ...(req.u.role === 'Member' ? { assignee_id: req.u.id } : {}) },
      select: { id: true, project_id: true, title: true, assignee_id: true, status: true, due: true },
      orderBy: { id: 'asc' },
      take,
      skip,
    });
    res.json(rows.map(taskOut));
  }),
);
app.post(
  '/api/tasks',
  staff,
  h(async (req, res) => {
    const b = req.body,
      org_id = req.u.org_id,
      project_id = toId(b.project_id),
      assignee_id = b.assignee_id ? toId(b.assignee_id) : null;
    if (!(await prisma.project.findFirst({ where: { id: project_id, org_id, archived: false } })))
      fail(404, 'Project not found');
    if (assignee_id && !(await prisma.user.findFirst({ where: { id: assignee_id, org_id } })))
      fail(404, 'Assignee not found');
    const t = await prisma.task.create({
      data: { org_id, project_id, title: str(b.title, 'title'), assignee_id, due: b.due ? toDate(b.due) : null },
    });
    res.status(201).json(taskOut(t));
  }),
);
app.patch(
  '/api/tasks/:id',
  h(async (req, res) => {
    const status = req.body.status;
    if (!['To Do', 'In Progress', 'Done'].includes(status)) fail(400, 'Invalid status');
    const id = toId(req.params.id);
    const r = await prisma.task.updateMany({
      where: { id, org_id: req.u.org_id, ...(req.u.role === 'Member' ? { assignee_id: req.u.id } : {}) },
      data: { status },
    });
    if (!r.count) fail(404, 'Task not found');
    res.json(taskOut(await prisma.task.findUniqueOrThrow({ where: { id } })));
  }),
);

app.get(
  '/api/usage',
  admins,
  h(async (req, res) => {
    const org_id = req.u.org_id;
    const o = await prisma.org.findUniqueOrThrow({ where: { id: org_id } });
    const p = await planOf(prisma, org_id);
    res.json({
      plan: o.plan,
      sub_status: o.sub_status,
      seats: p.seats,
      projects: p.projects,
      analytics: p.analytics,
      seats_used: await prisma.user.count({ where: { org_id } }),
      projects_used: await prisma.project.count({ where: { org_id, archived: false } }),
    });
  }),
);
app.post(
  '/api/billing/plan',
  owner,
  h(async (req, res) => {
    const origin =
      process.env.APP_URL || process.env.RENDER_EXTERNAL_URL || `${req.protocol}://${req.get('host')}`;
    try {
      res.json(await billing.changePlan(prisma, stripe, req.u, req.body.plan, origin));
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
      res.json(await billing.history(prisma, stripe, req.u.org_id));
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
    const p = await planOf(prisma, req.u.org_id);
    if (!p[ENTITLEMENTS[name]])
      fail(403, 'Your plan does not include advanced analytics. Upgrade your plan.', 'PLAN_LIMIT');
    next();
  })().catch(next);
app.get(
  '/api/analytics',
  admins,
  entitled('ADVANCED_ANALYTICS'),
  h(async (req, res) => {
    const org = req.u.org_id;
    const status = await prisma.$queryRaw<{ status: string; count: number }[]>`
      SELECT t.status,count(*)::int AS count FROM tasks t JOIN projects p ON p.id=t.project_id AND NOT p.archived
      WHERE t.org_id=${org} GROUP BY t.status ORDER BY t.status`;
    const [late] = await prisma.$queryRaw<{ count: number }[]>`
      SELECT count(*)::int AS count FROM tasks t JOIN projects p ON p.id=t.project_id AND NOT p.archived
      WHERE t.org_id=${org} AND t.status<>'Done' AND t.due<CURRENT_DATE`;
    const members = await prisma.$queryRaw<{ name: string; open: number; done: number }[]>`
      SELECT u.name,count(t.id) FILTER (WHERE t.status<>'Done')::int AS open,
        count(t.id) FILTER (WHERE t.status='Done')::int AS done
      FROM users u LEFT JOIN (SELECT t.* FROM tasks t JOIN projects p ON p.id=t.project_id AND NOT p.archived) t
        ON t.assignee_id=u.id
      WHERE u.org_id=${org} GROUP BY u.id ORDER BY u.id`;
    res.json({ status, overdue: late.count, members });
  }),
);
// optional filters: ?action=ROLE_CHANGE&actor=12&page=2
app.get(
  '/api/audit',
  admins,
  h(async (req, res) => {
    const { action, actor } = req.query,
      [take, skip] = page(req),
      org_id = req.u.org_id;
    const rows = await prisma.auditLog.findMany({
      where: {
        org_id,
        ...(action ? { action: String(action) } : {}),
        ...(actor ? { actor_id: toId(actor) } : {}),
      },
      orderBy: { id: 'desc' },
      take,
      skip,
    });
    const users = await prisma.user.findMany({ where: { org_id }, select: { id: true, name: true } });
    const names = new Map(users.map((u) => [u.id, u.name]));
    res.json(
      rows.map((a) => ({
        actor_id: a.actor_id,
        actor: (a.actor_id && names.get(a.actor_id)) || null,
        action: a.action,
        target: a.target,
        at: a.at,
      })),
    );
  }),
);
app.use((e: any, _req: Request, res: Response, _next: NextFunction) => {
  const duplicate = ['23505', 'P2002'].includes(e.code);
  const bad = ['22P02', '22007', '22008'].includes(e.code);
  const status = duplicate ? 409 : bad ? 400 : e.status || 500;
  if (status === 500) console.error(e);
  res
    .status(status)
    .json({
      error: {
        code: e.code || 'ERROR',
        message:
          duplicate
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
// applies Prisma migrations; a database created before Prisma is marked as already at 0_init
async function migrate() {
  const root = path.join(__dirname, '..');
  const cli = (...args: string[]) =>
    execFileSync(process.execPath, [require.resolve('prisma/build/index.js'), 'migrate', ...args], {
      cwd: root,
      stdio: 'inherit',
    });
  const [t] = await prisma.$queryRaw<{ app: boolean; history: boolean }[]>`
    SELECT to_regclass('orgs') IS NOT NULL AS app, to_regclass('_prisma_migrations') IS NOT NULL AS history`;
  if (t.app && !t.history) {
    await prisma.$executeRawUnsafe(
      'ALTER TABLE orgs ADD COLUMN IF NOT EXISTS stripe_sub text, ADD COLUMN IF NOT EXISTS sub_status text, ADD COLUMN IF NOT EXISTS stripe_customer text',
    );
    await prisma.$executeRawUnsafe('ALTER TABLE projects ADD COLUMN IF NOT EXISTS customer_id int REFERENCES customers');
    await prisma.$executeRawUnsafe(
      'CREATE TABLE IF NOT EXISTS resets(token text PRIMARY KEY, user_id int NOT NULL REFERENCES users ON DELETE CASCADE, expires timestamptz NOT NULL)',
    );
    cli('resolve', '--applied', '0_init');
  }
  cli('deploy');
}
// started directly: run the server. required by tests: only export it
if (require.main === module)
  migrate()
    .then(() => cache.startJobs(prisma))
    .then(() => app.listen(process.env.PORT || 3000, () => console.log('FlowSuite running')))
    .catch((e) => {
      console.error(e);
      process.exit(1);
    });
export { app, prisma, migrate };
