# KrikBuzz Live — Backend Architecture

This document explains the Phase 2 backend foundation and Prisma 7 runtime integration located in `server/`.

---

## 1. Request & Startup Lifecycle

```mermaid
flowchart TD
    A["index.js (Startup)"] --> B["Load & validate env.js"]
    B --> C["connectDatabase() via Prisma 7 + pg.Pool"]
    C -->|"Success"| D["app.listen(env.port)"]
    C -->|"Failure"| E["Log sanitized error, disconnect pool, exit(1)"]

    subgraph Express Pipeline ["app.js Middleware Pipeline"]
        M1["requestLogger"] --> M2["cors (CLIENT_URL)"]
        M2 --> M3["express.json (1mb limit)"]
        M3 --> M4["/api routes"]
        M4 -->|"Matched"| R["Controller → Service → Prisma"]
        M4 -->|"Unmatched"| M5["notFoundHandler (404 AppError)"]
        M5 --> M6["errorHandler (centralized JSON error)"]
        R -.->|"Thrown / rejected error"| M6
    end

    D --> M1
```

---

## 2. Difference Between `app.js` and `index.js`

| File | Responsibility | Why Separated? |
| :--- | :--- | :--- |
| [`src/app.js`](../src/app.js) | Builds and configures the Express application (middleware, CORS, routes, 404, error handler) and exports `app`. **Does not** call `listen()` or connect to the DB. | Keeps HTTP pipeline configuration pure and reusable for integration tests or alternate entrypoints without binding a real port. |
| [`src/index.js`](../src/index.js) | Boots the runtime: validates env config, verifies PostgreSQL connectivity, starts the HTTP server on `env.port`, and registers graceful shutdown/crash handlers. | Isolates process-level side effects (`listen`, `process.on`, `process.exit`) in one place. |

---

## 3. How Prisma 7 Connects to PostgreSQL (and Why a Driver Adapter Is Needed)

In earlier versions of Prisma (v5/v6), Prisma Client shipped with a native Rust query engine binary that opened and managed its own database connections from a URL embedded in `schema.prisma`.

In **Prisma ORM 7**:
- The legacy Rust engine is replaced in the SQL client path by a pure-JavaScript **driver adapter** model.
- Connection URLs are moved out of `schema.prisma` into [`prisma7.config.ts`](../prisma7.config.ts) (for CLI commands) and passed explicitly at runtime via the adapter.
- For PostgreSQL on Node.js, the official adapter is **`@prisma/adapter-pg`**, backed by the native **`pg` (`node-postgres`)** driver and connection pool.

Why this helps:
- **No native query engine binary** required at runtime.
- **Explicit pool control** (`max`, `idleTimeoutMillis`, `connectionTimeoutMillis`, `onPoolError`).
- **Standard PostgreSQL driver behavior** that integrates cleanly with graceful shutdown (`pool.end()`).

### Plain JavaScript ES Module Compatibility (Node.js 22.14.0)

Prisma 7's default `prisma-client` generator outputs TypeScript files (`.ts` imports) into `src/generated/prisma/`. Standard `node src/index.js` on Node `v22.14.0` throws `ERR_UNKNOWN_FILE_EXTENSION: Unknown file extension ".ts"`.

To keep `schema.prisma` and the existing migration completely untouched — and avoid introducing TypeScript or `tsx` as extra build/runtime dependencies — [`server/package.json`](../package.json) runs Node 22's built-in type-stripping flag:

```json
"dev": "node --experimental-strip-types --watch src/index.js",
"start": "node --experimental-strip-types src/index.js"
```

- On Node `v22.14.0`, this runs `src/generated/prisma/client.ts` natively with an `ExperimentalWarning` on startup.
- On Node `v22.18+` / `v24+`, type stripping is enabled by default without needing the flag.

---

## 4. Singleton Prisma Client Pattern

Every `new PrismaClient()` + `new pg.Pool()` allocates a pool of TCP connections to PostgreSQL. Creating multiple instances during development reloads (`node --watch`) or across modules quickly exhausts database connections.

In [`src/config/prisma.js`](../src/config/prisma.js):
- One `pg.Pool` and one `PrismaClient` are created and exported for the entire backend.
- In non-production environments, both references are cached on `globalThis` (`__krikbuzzPgPool`, `__krikbuzzPrisma`) so module reloads reuse the existing instances instead of leaking connections.
- `connectDatabase()` runs `prisma.$connect()` and `SELECT 1` to confirm real connectivity on startup.
- `disconnectDatabase()` idempotently calls `prisma.$disconnect()` and `pool.end()` (guarding with `isDisconnecting` and `pool.ended`).

---

## 5. Middleware Execution Flow

Order in [`src/app.js`](../src/app.js) is intentional:

1. **`app.disable('x-powered-by')`** — Avoids advertising the Express header unnecessarily.
2. **`requestLogger`** — Starts a high-resolution timer and logs `<method> <url> <status> <duration>ms` when the response finishes.
3. **`cors(corsOptions)`** — Reads allowed origins from `CLIENT_URL` (single URL or comma-separated list). Requests without an `Origin` header (curl, health probes) are allowed; disallowed browser origins receive HTTP `403` (`CORS_NOT_ALLOWED`).
4. **`express.json({ limit: '1mb' })`** — Parses JSON bodies safely with a size cap to prevent oversized payload abuse.
5. **`/api` router** — Dispatches API routes:
   - `GET /api/health` → liveness check returning `{"status":"ok"}`.
   - `GET /api/health/db` → database readiness check running `SELECT 1` via `health.service.js`; returns `200` when connected or `503` when unavailable.
6. **`notFoundHandler`** — Catches any unmatched route and calls `next(new AppError(..., 404, 'NOT_FOUND'))`.
7. **`errorHandler`** — Four-argument `(err, req, res, next)` middleware that formats all errors into consistent JSON responses.

---

## 6. Error-Handling Flow

- **Operational errors** use [`AppError`](../src/utils/AppError.js) (carrying `statusCode`, `code`, and `isOperational = true`).
- **Express 5** automatically catches rejected promises from `async` route handlers and forwards them to `errorHandler` — no manual `try/catch` wrapper is needed on every route.
- **Malformed JSON** payloads from `express.json()` return HTTP `400` (`INVALID_JSON`).
- **CORS rejections** return HTTP `403` (`CORS_NOT_ALLOWED`).
- **Unexpected errors (5xx)** are logged server-side with any PostgreSQL connection URLs redacted (`[REDACTED_DATABASE_URL]`), while the client receives only a generic `{"status":"error","code":"INTERNAL_ERROR","message":"Internal server error"}`.

---

## 7. Graceful Shutdown

When the process receives `SIGINT` (Ctrl+C) or `SIGTERM` (container/orchestrator stop), [`src/index.js`](../src/index.js):

1. Guards against duplicate signals with `isShuttingDown`.
2. Arms a 10-second `.unref()` safety timeout so a stuck socket cannot hang shutdown forever.
3. Calls `server.close(...)` to stop accepting new connections and wait for active requests to finish.
4. Calls `disconnectDatabase()` to close the Prisma Client and end the PostgreSQL pool cleanly.
5. Exits with code `0` (or `1` on fatal errors / unhandled rejections / uncaught exceptions).

---

## 8. Environment Variable Management

[`src/config/env.js`](../src/config/env.js) is the **single module** that loads `.env` (`import 'dotenv/config'`) and parses/validates configuration:

- `PORT` — Validated integer (`1–65535`), defaults to `5000`.
- `NODE_ENV` — Defaults to `development`; exposes `isProduction` and `isDevelopment`.
- `DATABASE_URL` — **Required**; throws immediately at startup if missing (never logged).
- `CLIENT_URL` — Parsed into `clientUrls` array (supports comma-separated origins), defaults to `http://localhost:5173`.
- `JWT_SECRET` — Placeholder ready for the authentication phase (unused in Phase 2).

The exported `env` object is frozen with `Object.freeze(...)` to prevent accidental mutation. Real secrets stay only in `server/.env` (gitignored), templates stay in `server/.env.example`, and server env vars are **never** exposed to `client/`.

---

## 9. Important File Map

| File | Responsibility |
| :--- | :--- |
| `src/config/env.js` | Centralized dotenv loading, validation, and frozen config object. |
| `src/config/prisma.js` | Singleton `pg.Pool` + `PrismaPg` + `PrismaClient` and lifecycle helpers. |
| `src/utils/AppError.js` | Operational HTTP error class. |
| `src/middleware/requestLogger.js` | Zero-dependency HTTP request duration logger. |
| `src/middleware/notFound.js` | 404 handler forwarding `AppError` to `errorHandler`. |
| `src/middleware/errorHandler.js` | Centralized JSON error formatter with URL redaction. |
| `src/services/health.service.js` | Database readiness probe (`SELECT 1`). |
| `src/controllers/health.controller.js` | Handlers for `GET /api/health` and `GET /api/health/db`. |
| `src/routes/health.routes.js` | Route definitions under `/api/health`. |
| `src/routes/index.js` | Root `/api` router aggregator. |
| `src/app.js` | Express application pipeline (decoupled from network binding). |
| `src/index.js` | Startup DB check, `app.listen()`, and graceful shutdown handlers. |
