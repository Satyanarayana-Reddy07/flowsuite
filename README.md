# FlowSuite

Multi-tenant SaaS workspace: organizations, members and roles, projects, tasks, customers and subscription billing.

**Stack:** Node.js 20, Express, PostgreSQL 16, Redis + BullMQ, plain HTML/JavaScript UI, Stripe (test mode), Docker.

## Local setup

1. Create a `.env` file (never commit it):

       STRIPE_SECRET_KEY=sk_test_...
       STRIPE_WEBHOOK_SECRET=whsec_...

2. `docker compose up --build -d`
3. Open http://localhost:3000

The app also runs without Stripe keys; plan changes are then unavailable.

## Environment variables

| Name | Purpose |
|---|---|
| `DATABASE_URL` | PostgreSQL connection string (set by Docker Compose) |
| `REDIS_URL` | Redis for usage counters, login rate limit and the usage sync job (set by Docker Compose). Optional: without it Postgres is used |
| `JWT_SECRET` | Signs access tokens. Required |
| `REFRESH_SECRET` | Signs refresh tokens. Required |
| `STRIPE_SECRET_KEY` | Stripe test secret key |
| `STRIPE_WEBHOOK_SECRET` | Verifies webhook signatures |
| `APP_URL` | Public URL for Stripe redirects. Set this when deployed |
| `PORT` | Defaults to 3000 |

Docker Compose has development defaults for the JWT secrets. Set real values before deploying.

## Stripe webhooks (local)

    stripe listen --events "checkout.session.completed,customer.subscription.updated,customer.subscription.deleted" --forward-to localhost:3000/api/billing/webhook

Copy the `whsec_...` value into `.env`, then run `docker compose up -d`. Test card: `4242 4242 4242 4242`.

## Tests and lint

With the app running:

    npm install
    npm run lint
    npm test

GitHub Actions runs lint, build, tests and the coverage check on every push (`.github/workflows/ci.yml`).

## Plans

| Plan | INR / month | Seats | Projects | API calls / month | Analytics flag |
|---|---|---|---|---|---|
| Free | 0 | 3 | 2 | 1,000 | No |
| Starter | 499 | 10 | 20 | 10,000 | No |
| Professional | 999 | 50 | Unlimited | 100,000 | Yes |

## Documentation

- API: [docs/openapi.json](docs/openapi.json) (open in https://editor.swagger.io)
- Design: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)

## Not yet done

React + TypeScript UI, Prisma, billing history, customer-project linking,
advanced analytics feature.

## Coverage

Needs an empty Postgres database: `DATABASE_URL=postgres://... npm run coverage` (fails below 70%).
