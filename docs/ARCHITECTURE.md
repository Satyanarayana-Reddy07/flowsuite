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
so parallel requests cannot pass a limit. Monthly API calls are counted in the `usage` table.

## Billing
The server re-reads each subscription from Stripe before updating the database, so repeated or
out-of-order events are safe. Cancelling keeps paid features until the period ends.

## Known trade-offs
- `schema.sql` runs only on a new database; there is no migration tool yet.
- The compose file has no database volume for data, so data is not guaranteed to survive container removal.
- The login rate limit is held in memory, so it resets on restart and is per instance.
