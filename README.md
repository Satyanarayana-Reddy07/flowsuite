# FlowSuite (core slice)
Run: `docker compose up --build`, open http://localhost:3000
Test (server running, Node 20+): `npm test`
Env: DATABASE_URL, JWT_SECRET, REFRESH_SECRET (set real secrets before deploying)

## Architecture
Every tenant table has `org_id`; every query filters by the org of the logged-in user, never by a client value.
Plan limits live in the `plans` table; an org row lock stops parallel requests crossing them.

## Pending vs PRD
React+TypeScript UI (tasks, invites, members, audit screens), Stripe checkout/webhooks, password reset, Redis,
Prisma, OpenAPI docs, GitHub Actions CI, more tests (70% coverage), billing history, subscription states,
customer-project linking, ADVANCED_ANALYTICS check, cloud deployment.
