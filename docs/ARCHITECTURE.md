# Architecture

    Browser (public/index.html) --> Express API (server.js, billing.js) --> PostgreSQL
    Stripe --- signed webhook ----> /api/billing/webhook

## Tenant isolation
Tenant data tables carry `org_id`. Protected queries take it from the logged-in user's database record,
never from the request. Another organization's record returns 404.

## Authentication and roles
Access tokens last 15 minutes, refresh tokens 7 days. Logout increases the user's token version,
which invalidates older tokens. The role is read from the database on every request and checked by the API.

## Plan limits
Limits are rows in the `plans` table. Creating a project or invite locks the organization row,
so parallel requests cannot pass a limit. Monthly API calls are counted in Redis and saved to the `usage` table every 5 minutes
(without `REDIS_URL` they are counted in the table directly). Paid features such as analytics are
checked through a named entitlement read from the `plans` table.

## Billing
The server re-reads each subscription from Stripe before updating the database, so repeated or
out-of-order events are safe. Cancelling keeps paid features until the period ends.

## Known trade-offs
- Schema changes are Prisma migrations in `prisma/migrations`, applied at startup; databases created before Prisma are marked as already at `0_init`.
- The compose file has no database volume for data, so data is not guaranteed to survive container removal.
- Without `REDIS_URL` the login rate limit is held in memory, per instance.
- Invite and reset tokens are shared manually; the app does not send email.
- Past Due has no app-side grace period; restriction follows Stripe's subscription status.
