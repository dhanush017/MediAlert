# MediAlert

A medication adherence system for elderly users. Reminders and one-tap dose confirmation run through a Telegram bot, a web view shows today's doses and the caregiver dashboard, and an append-only audit log records every change to a schedule.

MediAlert is a reminder tool. It is not medical advice and does not replace a doctor or pharmacist.

## Status

Day 1 established SQL migrations, an append-only audit log, a least-privilege app role, a health endpoint, formatting and lint checks, and CI. The Day 2 implementation adds account registration and login, rotating refresh tokens, role updates, Telegram account linking and consent capture, patient-approved caregiver links, medicine schedules, dose tracking, reminders, caregiver alerts, and a React web interface for patients and caregivers. The app is ready for local verification; Telegram and scheduled reminders require their respective credentials.

## Layout

```
medialert/
  backend/     Node.js + TypeScript API, Telegram webhook, scheduler endpoint
  frontend/    React + Vite web view for patients and caregivers
  docs/        API notes, architecture diagram, evaluation results
```

## Architecture

```mermaid
flowchart LR
  patient([Patient on Telegram]) <-->|buttons and typed replies| tg[Telegram Bot API]
  caregiver([Caregiver on Telegram]) <--> tg
  tg -->|webhook, secret token| api[Backend API]
  web([Web view]) -->|HTTPS| api
  qstash[Upstash QStash] -->|POST /api/process-reminders every 5 min, signed| api
  api --> db[(PostgreSQL)]
  api -->|reminders and alerts| tg
  db --- audit[(audit_logs: append-only)]
```

The backend writes to PostgreSQL through the `medialert_app` role, which can only INSERT and SELECT on `audit_logs`. Scheduling runs outside the server, so free hosts that sleep do not miss reminders.

## Stack

Backend: Node.js, TypeScript, PostgreSQL (Neon or Supabase free tier).
Frontend: React, Vite.
Channel: Telegram Bot API (free, no DLT registration needed). SMS and phone OTP are not part of the current delivery or account-linking flow.
Scheduling: Upstash QStash calls `POST /api/process-reminders` every 5 minutes.
Prescription reading: local open-source vision model via Ollama in production; a free vision API only for development with synthetic prescriptions.

## Getting started

Requires Node.js 20 or later and Docker Desktop (for the local PostgreSQL service).

```bash
cp backend/.env.example backend/.env   # only if backend/.env does not already exist
npm ci
docker compose up -d db
npm run migrate --workspace @medialert/backend
npm run dev
```

If `backend/.env` already exists, keep it and set its `DATABASE_URL` to `postgres://postgres:postgres@localhost:5432/medialert` before migrating. The example file uses a development-only JWT secret; replace it before deploying. Local SQL migrations are applied in filename order and recorded with SHA-256 checksums in `schema_migrations`. The migration runner refuses to replay migrations into a database that already has MediAlert tables but no recorded migration history.

After the backend starts, confirm that `http://localhost:3000/health` returns `200` with `status: ok`. Telegram and QStash credentials are optional for local startup; their features remain unavailable until configured.

Checks: `npm run format:check`, `npm run lint`, `npm run build`, and `npm test`. The database tests skip when `DATABASE_URL` is not set.

## Deploying the backend to Render

The root render.yaml defines a free Render web service for the backend. Create a Render Blueprint from this repository and provide DATABASE_URL, TELEGRAM_BOT_TOKEN, and TELEGRAM_WEBHOOK_SECRET as Render environment variables. Render generates a new JWT_SECRET. The service runs the migration runner before starting the API and exposes /health as its health check. QStash variables can be added after the public service URL is available.

## Environment

Secrets live in environment variables only. See `backend/.env.example` for the full list. For scheduled reminders, set `QSTASH_ENDPOINT_URL` to the deployed HTTPS URL ending in `/api/process-reminders`, and set both QStash signing keys from the QStash console. The endpoint verifies the signature against the configured URL and exact request body before generating the day's dose events and sending due reminders. Never log message text, medicine names, or chat IDs.

Telegram reminders include **Taken** and **Skipped** buttons. Tapping either records the dose on the linked patient's account and appends an audit entry.

The same scheduler marks unresolved doses as missed after a one-hour grace period. Three consecutive missed doses for a medicine open one caregiver alert; active, linked caregivers with current Telegram consent receive a notification. Alerts close once the latest three dose events no longer form a missed streak. Apply all SQL migrations before deploying this flow.

## Privacy

Telegram delivers messages, and bot chats are not end-to-end encrypted. The consent step in the bot says so. Account deletion and data export are planned for Day 6.
