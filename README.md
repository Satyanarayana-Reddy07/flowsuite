# FlowSuite

**Live demo:** https://flowsuite-yfal.onrender.com/ (the free server may take a minute to wake up)

Multi-tenant SaaS workspace: organizations, members and roles, projects, tasks, customers and subscription billing.

**Stack:** Node.js 20, Express, TypeScript, PostgreSQL 16 with Prisma, Redis + BullMQ, React (Vite) + TypeScript + Tailwind, Stripe (test mode), Docker.

## Features

- Register, log in, password reset by email, JWT access and refresh tokens
- Each organization's data is isolated; roles: Owner, Admin, Manager, Member
- Projects, tasks and customers
- Free, Starter and Professional plans with seat, project and API limits
- Stripe test-mode checkout, webhook and billing history
- Member invites, audit log and analytics

## Screenshots

**Billing and plan usage**

![Billing page](docs/screenshots/billing.png)

**Plan limit on the Free plan**

![Project limit message](docs/screenshots/plan-limit.png)

## Local setup

1. Create a `.env` file (never commit it):

       STRIPE_SECRET_KEY=sk_test_...
       STRIPE_WEBHOOK_SECRET=whsec_...

2. `docker compose up --build -d`
3. Open http://localhost:5173 (web container). http://localhost:3000 serves the API and the same React build.

For UI development: `cd web && npm install && npm run dev`.

The app also runs without Stripe keys; plan changes are then unavailable.

## Environment variables

| Name | Purpose |
|---|---|
| `DATABASE_URL` | PostgreSQL connection string (set by Docker Compose) |
| `JWT_SECRET` | Signs access tokens. Required |
| `REFRESH_SECRET` | Signs refresh tokens. Required |
| `STRIPE_SECRET_KEY` | Stripe test secret key |
| `STRIPE_WEBHOOK_SECRET` | Verifies webhook signatures |
| `BREVO_API_KEY` | Brevo API key for password reset emails |
| `MAIL_FROM` | Sender address verified in Brevo |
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

## Coverage

Needs an empty Postgres database: `DATABASE_URL=postgres://... npm run coverage` (fails below 70%).
