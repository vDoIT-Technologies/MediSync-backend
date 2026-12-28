# MediSync Backend

Clinic & patient management API built with Node.js 22, Express, TypeScript, Prisma (PostgreSQL), Redis/BullMQ, and LiveKit.

## Local Development

```bash
cp .env.example .env
npm install
npm run prisma:generate
npm run dev
```

Available scripts:

- `npm run lint` — ESLint across `src` and `prisma`
- `npm run typecheck` — TypeScript check (`tsc --noEmit`)
- `npm test` — Vitest suite (`vitest run`)
- `npm run build` — Compile TypeScript to `dist/`
- `npm run prisma:migrate` — Run development migrations
- `npm run prisma:migrate:deploy` — Apply production migrations

## CI/CD Pipeline (`BE-004`)

Workflow: [`.github/workflows/ci-cd.yml`](.github/workflows/ci-cd.yml)

1. **Secret Scan (`secret-scan`)**: Runs `gitleaks` against full git history using [`.gitleaks.toml`](.gitleaks.toml).
2. **CI (`ci`)**: On pushes and PRs targeting `dev` and `main`, runs `npm ci`, `prisma generate`, and `lint -> typecheck -> test -> build`.
3. **Auto-deploy to Dev (`deploy-dev`)**: On merge/push to `dev` (after both `secret-scan` and `ci` pass), connects to the dev server over SSH and runs:
   - `git fetch origin dev && git checkout dev && git pull --ff-only origin dev`
   - `docker compose build`
   - `docker compose up -d --wait postgres redis`
   - `docker compose run --rm api npx prisma migrate deploy`
   - `docker compose up -d --remove-orphans`

### Required GitHub Actions Secrets

Configure these in **Settings → Secrets and variables → Actions** (or the `dev` environment):

| Secret | Required | Description |
| --- | --- | --- |
| `DEV_SSH_HOST` | Yes | Dev server hostname or IP |
| `DEV_SSH_USER` | Yes | SSH user with Docker and repo access |
| `DEV_SSH_KEY` | Yes | Private SSH key for deployment |
| `DEV_DEPLOY_PATH` | Yes | Absolute path to cloned `MediSync-backend` on dev server |
| `DEV_SSH_PORT` | No | SSH port (defaults to `22`) |
| `DEV_SSH_KNOWN_HOSTS` | No | Output of `ssh-keyscan <host>` for strict host verification |

### Dev Server Prerequisites

- Docker and Docker Compose installed, with `DEV_SSH_USER` permitted to run `docker compose`.
- Repository cloned at `DEV_DEPLOY_PATH` on branch `dev`.
- Server `.env` file present at `${DEV_DEPLOY_PATH}/.env` (never committed; copied from `.env.example` with real secrets).

## Patient Chatbot (AI)

- Set `CHATBOT_ENABLED=true` and `LLM_API_KEY` in `.env` (provider is auto-detected from key prefix, or set `LLM_PROVIDER=openai|gemini|anthropic|xai` and optional `LLM_MODEL`).
- Smoke test with one harmless API call: `npm run chat:smoke`
- Manual safety checklist: see [CHATBOT_MANUAL_CHECKLIST.md](./CHATBOT_MANUAL_CHECKLIST.md).
