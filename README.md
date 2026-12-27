# KrikBuzz Live

A real-time cricket live centre built with **React + Vite**, **Node.js + Express 5**, **Socket.IO**, **PostgreSQL**, **Prisma 7**, and **Gemini AI**.

## Live Demo & Links

- **Live App:** https://krik-buzz-seven.vercel.app/
- **Backend API:** https://krikbuzz-api-9e3t.onrender.com/api/health
- **Repository:** https://github.com/Aastha-Jain-7/KrikBuzz

> **Note:** The backend runs on Render's free tier, so the first request after inactivity may take ~30–40 seconds to wake up. Once awake, the app automatically connects and switches to `LIVE STREAM`.

## Architecture Overview

- **Backend (`server/`)**:
  - **PostgreSQL + Prisma 7** (`@prisma/adapter-pg` + `pg.Pool` singleton): persists `users`, `matches`, `balls`, `predictions`, and `chat_messages`.
  - **Auth & RBAC**: JWT (`HS256`), `bcrypt`, public signup always assigns `FAN`, `ADMIN` provisioned via CLI (`npm run admin:provision`).
  - **Cricket Scoring Engine & Simulator**: Pure scoring math (`scoring.service.js`), row-locked transactional writes (`SELECT ... FOR UPDATE` in `recordBall`), non-overlapping demo match simulator (`ballSimulator.js`).
  - **Socket.IO Realtime Layer** (`src/sockets/`): Match-specific rooms (`match:<matchId>`), historical ball recovery (`?matchId=...&since=...`), race-condition-proof buffering during recovery-to-live handoff, strict sequence ordering, and non-blocking post-commit publishing.
  - **Predictions & Leaderboard**: Transactional over-lock serialized with `recordBall`, idempotent `updateMany` scoring (`10` exact / `3` adjacent / `0` miss, including extras), standard competition ranking (`1, 1, 3`) for ties.
  - **Fan Chat & Gemini AI**: Rate-limited chat (5 msgs/10s/user), AI moderation (`422` reject, fail-safe `503` on provider failure), async post-commit ball commentary, **Ask the Match** grounded strictly in PostgreSQL facts, and 3-highlight **Innings Summary**.
- **Frontend (`client/`)**:
  - Mobile-first dark stadium UI with live scoreboard, ball-by-ball feed + AI commentary, next-over predictions, live leaderboard, moderated fan chat, Ask the Match, auth modal, reconnect recovery via `since`, and installable PWA static shell cache.

## Local Setup

### 1. Backend
```bash
cd server
cp .env.example .env   # Fill DATABASE_URL, JWT_SECRET (32+ chars), optional GEMINI_API_KEY
npm install
npx prisma generate
npx prisma migrate deploy
npm run dev            # http://localhost:5000
```

### 2. Frontend
```bash
cd client
cp .env.example .env   # VITE_API_URL=http://localhost:5000
npm install
npm run dev            # http://localhost:5173
```

## REST API Endpoints

| Method | Path | Auth | Description |
|--------|------|------|-------------|
| `GET` | `/api/health` | Public | Liveness check |
| `GET` | `/api/health/db` | Public | PostgreSQL connectivity check |
| `POST` | `/api/auth/signup` | Public | Register `FAN` account |
| `POST` | `/api/auth/login` | Public | Login and receive JWT |
| `GET` | `/api/auth/me` | Auth | Current authenticated user |
| `GET` | `/api/matches` | Public | List matches with derived scoreboards |
| `GET` | `/api/matches/:id/balls?since=&limit=` | Public | Historical balls strictly after `since` |
| `POST` | `/api/matches/:id/simulate` | `ADMIN` | `start`, `stop`, `step`, or `status` |
| `POST` | `/api/matches/:id/predictions` | `FAN` | Submit prediction (`0-5`, `6-10`, `11+`) |
| `GET` | `/api/matches/:id/predictions/me` | Auth | Current user's match predictions |
| `GET` | `/api/matches/:id/leaderboard` | Public | Ranked leaderboard with tie handling |
| `GET` | `/api/matches/:id/chat?limit=&before=` | Public | Paginated visible chat history |
| `POST` | `/api/matches/:id/chat` | `FAN` | Moderated chat message (5/10s limit) |
| `POST` | `/api/matches/:id/ask` | Auth | Ask the Match (DB-grounded AI) |
| `GET` | `/api/matches/:id/innings/:innings/summary` | Public | 3 factual innings highlights |

## Socket.IO Events (Room: `match:<matchId>`)

- Client → Server: `match:join` (`{ matchId, since }`), `match:leave` (`{ matchId }`). (Also supports auto-join via `handshake.auth` or `handshake.query`.)
- Server → Client: `match:sync`, `match:reset`, `ball:new`, `ball:commentary`, `prediction:submitted`, `predictions:locked`, `predictions:finalized`, `leaderboard:updated`, `chat:message`, `match:error`.

## Testing & Verification

```bash
# Backend tests (requires running PostgreSQL)
cd server && npm test

# Frontend lint & production build
cd client && npm run lint && npm run build
```

## Deployment

- **Backend (Render)**: Blueprint provided at `server/render.yaml`. Set `DATABASE_URL`, `JWT_SECRET`, `CLIENT_URL` (your Vercel URL), and optional `GEMINI_API_KEY`. Start command runs `npx prisma migrate deploy && npm start`.
- **Frontend (Vercel)**: Config provided at `client/vercel.json`. Set root directory to `client` and env var `VITE_API_URL` to your deployed backend URL.
- **Database**: Any managed PostgreSQL 15+ (Neon, Supabase, Render Postgres). Never commit `.env` files.

## 20-Minute Walkthrough Outline

1. **Architecture (3 min)**: Layered Express 5 + Prisma 7 + PostgreSQL design, pure scoring engine, React live centre.
2. **Real-Time & Reconnect Recovery (5 min)**: `match:<matchId>` rooms, `since` cursor replay, `'recovering' → 'live'` buffer-and-drain state machine guaranteeing zero lost/duplicate/out-of-order balls.
3. **Scoring & Concurrency Correctness (5 min)**: `SELECT ... FOR UPDATE` serialization between `recordBall` and `submitPrediction`, locking on first delivery (even wides/no-balls), idempotent `updateMany` finalization, standard competition ranking.
4. **AI Grounding & Safety (4 min)**: Strict anti-hallucination system prompts, PostgreSQL context builder, AbortController timeouts, fail-safe moderation (`422`/`503`), non-blocking async commentary.
5. **Scalability & Production Readiness (3 min)**: Redis adapter seam on `io.adapter(...)`, rate limiters, PWA static shell cache, deployment blueprints, and 40 automated tests.
