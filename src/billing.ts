// Stripe test-mode billing: Checkout for new subscriptions, webhook as the source of truth
import express, { RequestHandler } from 'express';
import Stripe from 'stripe';
import { Database, User, fail } from './types';

type PaidPlan = { plan: string; sub: string | null; status: string };
// Copies one Stripe subscription into our database. Safe to run repeatedly.
async function sync(db: Database, stripe: Stripe, subId: string) {
  const s = await stripe.subscriptions.retrieve(subId); // latest state, even if events arrive out of order
  const org = Number(s.metadata.org_id),
    plan = s.metadata.plan;
  if (!org || !plan || !['Starter', 'Professional'].includes(plan)) return;
  const c = await db.connect();
  try {
    await c.query('BEGIN');
    const [o] = (await c.query('SELECT plan,stripe_sub,sub_status FROM orgs WHERE id=$1 FOR UPDATE', [org]))
      .rows;
    let next: PaidPlan | undefined;
    if (['active', 'trialing', 'past_due'].includes(s.status))
      next = { plan, sub: s.id, status: s.cancel_at_period_end ? 'CANCELLED' : s.status.toUpperCase() };
    else if (['canceled', 'unpaid', 'incomplete_expired'].includes(s.status) && o && o.stripe_sub === s.id)
      next = { plan: 'Free', sub: null, status: 'EXPIRED' };
    if (o && next) {
      await c.query(
        'UPDATE orgs SET plan=$1,stripe_sub=$2,sub_status=$3,stripe_customer=COALESCE($5,stripe_customer) WHERE id=$4',
        [next.plan, next.sub, next.status, org, s.customer || null],
      );
      if (o.plan !== next.plan || o.sub_status !== next.status)
        await c.query('INSERT INTO audit_logs(org_id,actor_id,action,target) VALUES($1,$2,$3,$4)', [
          org,
          Number(s.metadata.user_id) || null,
          'PLAN_CHANGE',
          `${next.plan} (${next.status})`,
        ]);
    }
    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
}

const client = () => (process.env.STRIPE_SECRET_KEY ? new Stripe(process.env.STRIPE_SECRET_KEY) : null);

// must be mounted BEFORE express.json(): the signature is checked against the raw body
function webhook(db: Database, stripe: Stripe | null): RequestHandler[] {
  return [
    express.raw({ type: 'application/json' }),
    async (req, res) => {
      const secret = process.env.STRIPE_WEBHOOK_SECRET;
      if (!stripe || !secret) {
        res.status(503).json({ error: { message: 'Webhook not configured' } });
        return;
      }
      let event: Stripe.Event;
      try {
        event = stripe.webhooks.constructEvent(req.body, req.headers['stripe-signature'] as string, secret);
      } catch {
        res.status(400).json({ error: { message: 'Bad signature' } });
        return;
      }
      try {
        const o = event.data.object as { id: string; subscription?: string };
        const subId =
          event.type === 'checkout.session.completed'
            ? o.subscription
            : event.type.startsWith('customer.subscription.')
              ? o.id
              : null;
        if (subId) await sync(db, stripe, subId);
        res.json({ received: true });
      } catch (e) {
        console.error(e);
        res.status(500).json({ error: { message: 'Webhook failed' } });
      } // Stripe retries
    },
  ];
}

const product = async (stripe: Stripe, plan: string) => {
  const id = 'flowsuite_' + plan.toLowerCase();
  try {
    await stripe.products.create({ id, name: 'FlowSuite ' + plan });
  } catch (e: any) {
    if (e.code !== 'resource_already_exists') throw e;
  }
  return id;
};

async function changePlan(db: Database, stripe: Stripe | null, user: User, planName: unknown, origin: string) {
  const [p] = (await db.query('SELECT name,price FROM plans WHERE name=$1', [planName])).rows;
  if (!p) fail(400, 'Unknown plan');
  if (!stripe) fail(503, 'Billing is not configured. Set STRIPE_SECRET_KEY.');
  const [o] = (await db.query('SELECT plan,stripe_sub,stripe_customer FROM orgs WHERE id=$1', [user.org_id]))
    .rows;
  if (p.price === 0) {
    if (!o.stripe_sub) fail(400, 'You are already on the Free plan');
    await stripe.subscriptions.update(o.stripe_sub, { cancel_at_period_end: true });
    await sync(db, stripe, o.stripe_sub);
    return { message: 'Subscription cancelled. Paid features stay until the period ends.' };
  }
  const metadata = { org_id: String(user.org_id), user_id: String(user.id), plan: p.name };
  const price_data = {
    currency: 'inr',
    unit_amount: p.price * 100,
    recurring: { interval: 'month' },
    product: await product(stripe, p.name),
  };
  if (o.stripe_sub) {
    // already paying: change that subscription, never create a second one
    const s = await stripe.subscriptions.retrieve(o.stripe_sub);
    await stripe.subscriptions.update(s.id, {
      cancel_at_period_end: false,
      metadata,
      items: [{ id: s.items.data[0].id, price_data }],
      payment_behavior: 'error_if_incomplete',
      proration_behavior: 'always_invoice',
    });
    await sync(db, stripe, s.id);
    return { message: `Plan changed to ${p.name}` };
  }
  const session = await stripe.checkout.sessions.create({
    mode: 'subscription',
    customer: o.stripe_customer || undefined,
    line_items: [{ price_data, quantity: 1 }],
    metadata,
    subscription_data: { metadata },
    success_url: origin + '/?billing=success',
    cancel_url: origin + '/?billing=cancelled',
  });
  return { url: session.url };
}
// plan changes come from our audit log, payments from Stripe invoices
async function history(db: Database, stripe: Stripe | null, orgId: number) {
  const changes = (
    await db.query(
      "SELECT target,at FROM audit_logs WHERE org_id=$1 AND action='PLAN_CHANGE' ORDER BY id DESC LIMIT 20",
      [orgId],
    )
  ).rows;
  const [o] = (await db.query('SELECT stripe_sub,stripe_customer FROM orgs WHERE id=$1', [orgId])).rows;
  const filter = o.stripe_customer
    ? { customer: o.stripe_customer }
    : o.stripe_sub
      ? { subscription: o.stripe_sub }
      : null;
  const list = stripe && filter ? (await stripe.invoices.list({ ...filter, limit: 20 })).data : [];
  return {
    changes,
    payments: list.map((i) => ({
      date: new Date(i.created * 1000),
      amount: i.amount_paid / 100,
      currency: i.currency.toUpperCase(),
      status: i.status,
      url: i.hosted_invoice_url,
    })),
  };
}
export { client, webhook, changePlan, sync, history };
