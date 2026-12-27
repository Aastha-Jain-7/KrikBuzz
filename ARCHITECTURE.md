# KrikBuzz Live — System Architecture

This document describes the end-to-end architecture, real-time synchronization protocol, concurrency guarantees, AI safety pipeline, and production deployment of **KrikBuzz Live**.

For detailed backend startup and Prisma 7 runtime internals, see [`server/docs/backend-architecture.md`](server/docs/backend-architecture.md).

---

## 1. High-Level System Diagram

```mermaid
flowchart LR
    Client["React 19 + Vite PWA\n(Vercel)"]
    API["Express 5 + Socket.IO + /ws\n(Render, Node 22)"]
    DB[("PostgreSQL 18\n(Prisma 7 + pg.Pool)")]
    AI["Gemini 2.5 Flash\n(REST API)"]

    Client -- "REST (HTTPS + Bearer JWT)" --> API
    Client <-- "Socket.IO (match:<id>)" --> API
    Client -. "Raw WebSocket (/ws)" .-> API
    API -- "Prisma Transactions\nSELECT ... FOR UPDATE" --> DB
    API -- "Moderation / Commentary\nAsk / Innings Summary" --> AI
```

| Layer | Technology | Production Host |
| :--- | :--- | :--- |
| **Frontend** | React 19, Vite, Socket.IO Client, PWA static shell | Vercel (`client/`) |
| **Backend API & Realtime** | Node.js 22, Express 5, Socket.IO, `ws` | Render (`server/`) |
| **Database & ORM** | PostgreSQL 18, Prisma 7 (`@prisma/adapter-pg` + `pg.Pool`) | Render Managed Postgres (`krikbuzz-db`) |
| **AI Provider** | Google Gemini REST API (`gemini-2.5-flash`) | External HTTPS (`x-goog-api-key`) |

---

## 2. Backend Layering & Separation of Concerns

```text
server/src/
├── config/       env.js (frozen validated env), prisma.js (singleton Pool + PrismaClient)
├── routes/       Express 5 routers under /api
├── controllers/  HTTP request/response handlers
├── validators/   Input validation & enum normalization
├── middleware/   auth/RBAC, rate limiting, requestLogger, notFound, errorHandler
├── services/     Pure scoring, predictions, chat, health, simulator, Gemini AI
├── sockets/      Socket.IO server, room helpers, match stream manager
├── scripts/      CLI admin provisioning (npm run admin:provision)
├── app.js        Pure Express pipeline (CORS allowlist, JSON cap, routes, errors)
└── index.js      Startup DB check, HTTP/Socket/WS server attach, graceful shutdown
```

- **`app.js` vs `index.js`:** `app.js` configures Express without binding a port or connecting to the database, keeping it cleanly testable. `index.js` validates PostgreSQL connectivity, attaches Socket.IO and native `/ws`, starts the HTTP server, initializes the demo match simulator, and handles `SIGINT`/`SIGTERM` shutdown.
- **Prisma 7 Runtime:** Uses `@prisma/adapter-pg` with a singleton `pg.Pool` instead of a legacy Rust query engine binary. CLI migrations auto-load `server/prisma7.config.ts`.

---

## 3. Dual Real-Time Transport & Zero-Drop Recovery

### Room-Per-Match Isolation
- **Socket.IO** (`server/src/sockets/socketServer.js`): Clients join `match:<matchId>` via `match:join` (or auto-subscribe through handshake query/auth). Events emitted: `match:sync`, `ball:new`, `ball:commentary`, `prediction:submitted`, `predictions:locked`, `predictions:finalized`, `leaderboard:updated`, `chat:message`, `match:error`.
- **Native WebSocket** (`/ws?matchId=<id>&since=<seq>`): Provides a lightweight raw WebSocket stream sending JSON events without Socket.IO protocol overhead.

### Reconnect Recovery (`since` Cursor)
1. Every persisted delivery receives a monotonically increasing integer `seq` per match.
2. On initial connect or reconnect, the client passes `since=<lastSeq>`.
3. The server queries PostgreSQL strictly after `since` and sends `match:sync` containing `{ matchId, since, recoveredCount, lastSeq, scoreboard }`.
4. While transitioning from `recovering` → `live`, incoming live events are buffered, deduplicated by `seq`, and drained in order so no delivery is dropped, duplicated, or rendered out of order.
5. **Post-commit publishing:** Database transactions always commit *before* emitting real-time events.

### Horizontal Scaling Seam
- `socketServer.js` is structured so `@socket.io/redis-adapter` can be attached via `io.adapter(...)` to fan out room broadcasts across multiple API instances without changing routes, scoring, or simulator code.

---

## 4. Transactional Scoring, Predictions & Concurrency

### Preventing the Over-Lock Race Condition
Both `recordBall` and `submitPrediction` (`server/src/services/prediction.service.js`) run inside `prisma.$transaction` and acquire a **pessimistic row lock** on the parent match row:

```sql
SELECT id, status, current_innings AS "currentInnings"
FROM matches
WHERE id = $matchId
FOR UPDATE;
```

- Locking the same `matches` row **strictly serializes** ball writes against prediction submissions inside PostgreSQL.
- As soon as `tx.ball.count({ where: { matchId, innings, over } }) > 0` — **including wides and no-balls** — the over is locked (`409 OVER_LOCKED`).
- Completed matches reject predictions (`409 MATCH_COMPLETED`); invalid over numbers return `400 VALIDATION_ERROR`.

### Scoring & Ranking Rules
- **Buckets (total over runs including extras):** `0-5`, `6-10`, `11+`.
- **Points:** `10` exact match, `3` adjacent bucket, `0` otherwise.
- **Idempotency:** Prediction finalization uses transactional `updateMany` guards so retries never double-award points.
- **Leaderboard:** Standard competition ranking (`1, 1, 3`) for ties.

---

## 5. Authentication, Security & Chat Moderation

- **Auth & RBAC:** `bcrypt` password hashing and `HS256` JWTs (`JWT_SECRET` generated server-side in production). Public signup is hard-coded to `FAN`; `ADMIN` accounts are provisioned exclusively via CLI (`npm run admin:provision`). Admin-only routes (e.g., `POST /api/matches/:id/simulate`) return `403 FORBIDDEN` for `FAN` tokens.
- **CORS:** Strict origin allowlist driven by `CLIENT_URL` (single origin or comma-separated list). Disallowed browser origins receive `403 CORS_NOT_ALLOWED`; non-browser probes without an `Origin` header remain permitted for health checks.
- **Chat Pipeline (`server/src/services/chat.service.js`):**
  1. Rate-limited (5 messages / 10 seconds per user).
  2. Synchronously moderated via Gemini before persistence.
  3. Rejected messages return `422 CHAT_MODERATED` and are never saved.
  4. **Fail-closed safety:** If the AI provider times out or errors, chat fails safely with `503`/`504` instead of persisting unmoderated text.
  5. Paginated with a `before` ISO timestamp cursor, reversed to chronological order.

---

## 6. AI Grounding & Resilience (`server/src/services/ai.service.js`)

| Feature | Execution | Temperature | Grounding & Failure Mode |
| :--- | :--- | :---: | :--- |
| **Chat Moderation** | Sync before DB insert | `0.0` | Forced JSON `{ allowed, reason }`; fails **closed** (`503`/`504`) |
| **Ball Commentary** | Async post-commit | `0.4` | One short sentence (≤ 22 words) from delivery facts only; fails **open** (logs & skips) |
| **Ask the Match** | `POST /api/matches/:id/ask` | `0.1` | Strictly grounded in PostgreSQL match JSON (`dataLastSeq`); admits missing data |
| **Innings Summary** | `GET /api/matches/:id/innings/:n/summary` | `0.2` | Exactly 3 factual bullet highlights from DB data only |

All Gemini calls:
- Authenticate via `x-goog-api-key` header (never in URLs or logs).
- Enforce an `AbortController` timeout (`AI_TIMEOUT_MS`, default `8000ms`).
- Accept an injectable `fetchImpl` so automated tests run deterministically offline.

---

## 7. Production Deployment

- **Render Blueprint (`server/render.yaml`):** Provisions both `krikbuzz-db` (managed PostgreSQL) and `krikbuzz-api` (Node 22 web service) with `DATABASE_URL` wired via `fromDatabase` and `JWT_SECRET` generated via `generateValue: true`.
  - Build command: `npm install --include=dev && npx prisma generate`
  - Start command: `npx prisma migrate deploy && npm start`
  - Health check: `GET /api/health` (and DB readiness probe at `GET /api/health/db`)
- **Vercel (`client/vercel.json`):** Serves the Vite production build from `client/` with SPA rewrites to `index.html`. Configured with `VITE_API_URL` pointing to the deployed Render backend.
- **Secrets Policy:** `.env` files are gitignored; only `.env.example` templates are tracked in Git.
