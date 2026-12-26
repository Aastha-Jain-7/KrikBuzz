# KrikBuzz Live — Database Design

This document explains the Phase 1 PostgreSQL database schema implemented with **Prisma ORM 7.10.1** in [`server/prisma/schema.prisma`](../prisma/schema.prisma) and applied via the initial migration `20261222141524_init`.

---

## 1. Entity-Relationship Overview

```mermaid
erDiagram
    User ||--o{ Prediction : submits
    User ||--o{ ChatMessage : posts
    Match ||--o{ Ball : records
    Match ||--o{ Prediction : receives
    Match ||--o{ ChatMessage : hosts

    User {
        string id PK
        string name
        string email UK
        string password
        Role role
        datetime created_at
        datetime updated_at
    }

    Match {
        string id PK
        string name
        string team_a
        string team_b
        MatchStatus status
        int current_innings
        datetime created_at
        datetime updated_at
    }

    Ball {
        string id PK
        string match_id FK
        int seq
        int innings
        int over
        int ball
        string batsman
        string bowler
        int runs_bat
        int extras
        ExtrasType extras_type
        int total_runs
        boolean is_wicket
        WicketType wicket_type
        string player_out
        boolean is_legal
        datetime created_at
    }

    Prediction {
        string id PK
        string match_id FK
        string user_id FK
        int innings
        int over
        PredictionBucket bucket
        int actual_runs
        int points_awarded
        datetime created_at
    }

    ChatMessage {
        string id PK
        string match_id FK
        string user_id FK
        string text
        ModerationStatus moderation_status
        datetime created_at
    }
```

### Prisma 7 Configuration Notes
- Database connection settings live in [`server/prisma7.config.ts`](../prisma7.config.ts), which loads `.env` via `dotenv/config` and reads `env("DATABASE_URL")`.
- The Prisma Client generator uses `provider = "prisma-client"` and outputs to `server/src/generated/prisma` (gitignored).
- All primary keys are `TEXT` (`String`), defaulting to UUIDs (`@default(uuid())`). Because `Match.id` is not restricted to PostgreSQL's strict `UUID` type or an auto-increment integer, the demo match can safely use `id = "demo"`.
- PostgreSQL table and column names use `snake_case` via `@@map` / `@map`, while Prisma Client exposes idiomatic `camelCase` properties in JavaScript.

---

## 2. Enums

| Enum | Values | Purpose |
| :--- | :--- | :--- |
| `Role` | `FAN`, `ADMIN` | Role-based access control. Defaults to `FAN`. |
| `MatchStatus` | `UPCOMING`, `LIVE`, `COMPLETED` | Lifecycle state of a match. Defaults to `UPCOMING`. |
| `ExtrasType` | `NONE`, `WIDE`, `NO_BALL`, `BYE`, `LEG_BYE`, `PENALTY` | Distinguishes extra types so overs and bowler stats are computed accurately. Defaults to `NONE`. |
| `WicketType` | `BOWLED`, `CAUGHT`, `LBW`, `RUN_OUT`, `STUMPED`, `HIT_WICKET`, `RETIRED_OUT`, `OBSTRUCTING_FIELD`, `TIMED_OUT` | Standard cricket dismissal modes when `isWicket = true`. |
| `PredictionBucket` | `0-5`, `6-10`, `11+` *(mapped from `RUNS_0_5`, `RUNS_6_10`, `RUNS_11_PLUS`)* | Target run-range buckets for per-over fan predictions. `@map` stores exact domain labels in PostgreSQL while keeping valid Prisma identifiers. |
| `ModerationStatus` | `VISIBLE`, `FLAGGED`, `HIDDEN` | Live chat moderation state. Defaults to `VISIBLE` so real-time chat stays responsive while still supporting AI/admin moderation. |

---

## 3. Models & Fields

### `User` → table `users`
Stores registered fans and administrators.

| Field | Column | Type | Notes |
| :--- | :--- | :--- | :--- |
| `id` | `id` | `TEXT` PK | Defaults to UUID. |
| `name` | `name` | `TEXT` | Display name shown in chat and leaderboards. |
| `email` | `email` | `TEXT` UNIQUE | Unique login identifier. |
| `password` | `password` | `TEXT` | Stores bcrypt password hash only (never plaintext). |
| `role` | `role` | `Role` | Defaults to `FAN`. |
| `createdAt` | `created_at` | `TIMESTAMP(3)` | Record creation timestamp. |
| `updatedAt` | `updated_at` | `TIMESTAMP(3)` | Automatically updated on modification. |

### `Match` → table `matches`
Represents a cricket match (live, upcoming, or completed).

| Field | Column | Type | Notes |
| :--- | :--- | :--- | :--- |
| `id` | `id` | `TEXT` PK | Defaults to UUID; allows custom string IDs such as `"demo"`. |
| `name` | `name` | `TEXT` | Match title/description (e.g., `"IND vs AUS — Final"`). |
| `teamA` | `team_a` | `TEXT` | First team name. |
| `teamB` | `team_b` | `TEXT` | Second team name. |
| `status` | `status` | `MatchStatus` | Defaults to `UPCOMING`. |
| `currentInnings` | `current_innings` | `INTEGER` | Defaults to `1`; transitions to `2` for the second innings. |
| `createdAt` | `created_at` | `TIMESTAMP(3)` | Record creation timestamp. |
| `updatedAt` | `updated_at` | `TIMESTAMP(3)` | Automatically updated on modification. |

**Why derived values are omitted from `Match`:** Totals such as team score, wickets, overs bowled, and run rate are intentionally **not** stored on `Match`. Deriving them from `Ball` records avoids stale or contradictory scores if a ball is inserted, corrected, or replayed.

### `Ball` → table `balls`
Append-style event log of every delivery in a match. This is the single source of truth for cricket scoring, commentary, overs, and prediction settlement.

| Field | Column | Type | Notes |
| :--- | :--- | :--- | :--- |
| `id` | `id` | `TEXT` PK | Defaults to UUID. |
| `matchId` | `match_id` | `TEXT` FK | References `matches.id`. |
| `seq` | `seq` | `INTEGER` | Strictly increasing sequence number per match (`1, 2, 3, ...`) for deterministic ordering, replay, and real-time catch-up. |
| `innings` | `innings` | `INTEGER` | Innings number (`1` or `2`). |
| `over` | `over` | `INTEGER` | Over number (`1`-based: over `1` represents `0.1–0.6`). |
| `ball` | `ball` | `INTEGER` | Delivery index within the over. |
| `batsman` | `batsman` | `TEXT` | Striker facing the delivery. |
| `bowler` | `bowler` | `TEXT` | Bowler delivering the ball. |
| `runsBat` | `runs_bat` | `INTEGER` | Runs scored off the bat (defaults to `0`). |
| `extras` | `extras` | `INTEGER` | Extra runs awarded (defaults to `0`). |
| `extrasType` | `extras_type` | `ExtrasType` | Type of extra (defaults to `NONE`). |
| `totalRuns` | `total_runs` | `INTEGER` | Total runs added to the team score on this ball (`runsBat + extras`). Enforced in the scoring service. |
| `isWicket` | `is_wicket` | `BOOLEAN` | `true` if a dismissal occurred on this delivery. |
| `wicketType` | `wicket_type` | `WicketType?` | Nullable; populated only when `isWicket = true`. |
| `playerOut` | `player_out` | `TEXT?` | Nullable; supports run-outs where the dismissed player is the non-striker. |
| `isLegal` | `is_legal` | `BOOLEAN` | `true` for legal deliveries (normal balls, byes, leg-byes); `false` for wides and no-balls (and standalone penalty runs). Determines accurate over progression (`6` legal balls = `1` completed over). |
| `createdAt` | `created_at` | `TIMESTAMP(3)` | Timestamp when the delivery was recorded. |

**Note on `totalRuns`:** Although derivable as `runsBat + extras`, it is stored explicitly as required for direct over-run aggregation and auditability. The backend scoring layer must always write `totalRuns = runsBat + extras` inside a transaction.

### `Prediction` → table `predictions`
Stores each fan's run-range prediction for an upcoming/current over.

| Field | Column | Type | Notes |
| :--- | :--- | :--- | :--- |
| `id` | `id` | `TEXT` PK | Defaults to UUID. |
| `matchId` | `match_id` | `TEXT` FK | References `matches.id`. |
| `userId` | `user_id` | `TEXT` FK | References `users.id`. |
| `innings` | `innings` | `INTEGER` | Target innings number. |
| `over` | `over` | `INTEGER` | Target over number. |
| `bucket` | `bucket` | `PredictionBucket` | Predicted run range (`0-5`, `6-10`, or `11+`). |
| `actualRuns` | `actual_runs` | `INTEGER?` | `NULL` until the over completes and is settled. |
| `pointsAwarded` | `points_awarded` | `INTEGER?` | `NULL` until scored; `0` means scored and incorrect, `> 0` means correct. This avoids conflating "not yet scored" with "0 points earned". |
| `createdAt` | `created_at` | `TIMESTAMP(3)` | Submission timestamp. |

### `ChatMessage` → table `chat_messages`
Stores per-match fan chat messages with moderation state.

| Field | Column | Type | Notes |
| :--- | :--- | :--- | :--- |
| `id` | `id` | `TEXT` PK | Defaults to UUID. |
| `matchId` | `match_id` | `TEXT` FK | References `matches.id`. |
| `userId` | `user_id` | `TEXT` FK | References `users.id`. |
| `text` | `text` | `TEXT` | Message content. |
| `moderationStatus` | `moderation_status` | `ModerationStatus` | Defaults to `VISIBLE`. |
| `createdAt` | `created_at` | `TIMESTAMP(3)` | Message timestamp. |

---

## 4. Relationships & Referential Actions

| Relation | Cardinality | Foreign Key | `ON DELETE` | `ON UPDATE` | Rationale |
| :--- | :--- | :--- | :--- | :--- | :--- |
| `Match` → `Ball` | 1 : N | `balls.match_id` | `CASCADE` | `CASCADE` | Deliveries cannot exist independently of their match. |
| `Match` → `Prediction` | 1 : N | `predictions.match_id` | `CASCADE` | `CASCADE` | Predictions are scoped to a specific match. |
| `User` → `Prediction` | 1 : N | `predictions.user_id` | `CASCADE` | `CASCADE` | Removing a user cleans up their predictions. |
| `Match` → `ChatMessage` | 1 : N | `chat_messages.match_id` | `CASCADE` | `CASCADE` | Chat messages are scoped to a specific match. |
| `User` → `ChatMessage` | 1 : N | `chat_messages.user_id` | `CASCADE` | `CASCADE` | Removing a user cleans up their chat messages. |

---

## 5. Unique Constraints & Concurrency Safety

| Table | Constraint | Columns | Why It Is Required |
| :--- | :--- | :--- | :--- |
| `users` | `users_email_key` | `(email)` | Prevents duplicate accounts even under simultaneous registration requests. |
| `balls` | `balls_match_id_seq_key` | `(match_id, seq)` | Guarantees every ball has a strictly unique sequence within its match. Protects against race conditions if two simulator/admin requests try to write the same next sequence concurrently. |
| `predictions` | `predictions_match_id_user_id_innings_over_key` | `(match_id, user_id, innings, over)` | Enforces "one prediction per user per match, innings, and over" at the database level so double-clicks or parallel API calls cannot create duplicates. |

---

## 6. Indexes & Query Patterns

| Table | Index Name | Columns | Query Pattern Optimized |
| :--- | :--- | :--- | :--- |
| `matches` | `matches_status_idx` | `(status)` | Listing `LIVE`, `UPCOMING`, or `COMPLETED` matches. |
| `balls` | `balls_match_id_seq_key` *(unique)* | `(match_id, seq)` | Fetching ordered commentary/ball feed and replaying deliveries after `lastSeq` on reconnect. |
| `balls` | `balls_match_id_innings_over_idx` | `(match_id, innings, over)` | Computing runs in a specific over (current over card, over-by-over summary, and settling predictions when an over ends). |
| `balls` | `balls_match_id_innings_is_legal_idx` | `(match_id, innings, is_legal)` | Counting legal deliveries (`WHERE is_legal = true`) to calculate overs accurately without scanning extras. |
| `predictions` | `predictions_match_id_user_id_innings_over_key` *(unique)* | `(match_id, user_id, innings, over)` | Checking whether a user already submitted a prediction for a given over. |
| `predictions` | `predictions_match_id_innings_over_idx` | `(match_id, innings, over)` | Fetching all predictions for an over during automated settlement once the over finishes. |
| `predictions` | `predictions_user_id_created_at_idx` | `(user_id, created_at)` | Rendering a user's prediction history in chronological order. |
| `chat_messages` | `chat_messages_match_id_moderation_status_created_at_idx` | `(match_id, moderation_status, created_at)` | Loading live match chat (`WHERE match_id = ? AND moderation_status = 'VISIBLE' ORDER BY created_at`) and moderation queues (`FLAGGED`/`HIDDEN`). |
| `chat_messages` | `chat_messages_user_id_idx` | `(user_id)` | Foreign-key lookup efficiency for user history, moderation actions, and cascading deletes. |

---

## 7. Design Trade-Offs & Future Integrity Hardening

- **Single `extrasType` per ball:** Covers the vast majority of cricket deliveries cleanly. Rare combined cases (e.g., no-ball + bye on the same delivery) can be documented or split into separate fields later if required.
- **`batsman` / `bowler` as strings:** Keeps Phase 1 lean without introducing `Team`/`Player` tables prematurely; can be normalized later if player career stats are added.
- **Application-level validation & future `CHECK` constraints:** Prisma schema syntax does not emit PostgreSQL `CHECK` constraints directly. The backend services should validate (and future raw SQL migrations can optionally enforce):
  - `innings IN (1, 2)` and `current_innings IN (1, 2)`
  - `seq > 0`, `over >= 1`, `ball >= 1`
  - `runs_bat >= 0`, `extras >= 0`, `total_runs = runs_bat + extras`
  - `NOT is_wicket OR wicket_type IS NOT NULL`
- **No `reset` / destructive changes:** Schema evolution should always proceed via additive `prisma migrate dev` migrations.
