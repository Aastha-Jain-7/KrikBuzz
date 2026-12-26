# KrikBuzz Live — Cricket Scoring Engine & Ball Simulator

Phase 4 implements match read APIs, a reusable cricket scoring engine, transactional ball persistence, an automatic background simulator for the `demo` match, and an admin-only simulation control endpoint.

---

## 1. Cricket Scoring Terminology & Rules

- **Legal vs. Illegal Deliveries:**
  - **Legal (`isLegal = true`):** Normal deliveries (`NONE`), `BYE`, `LEG_BYE`. Each advances the over's legal-ball count toward `6`.
  - **Illegal (`isLegal = false`):** `WIDE`, `NO_BALL`, `PENALTY`. Runs are added to the team total, **but** the legal-ball count does **not** advance (the ball must be re-bowled).
- **Overs Notation (Base-6, NOT Decimal):**
  - `formatOvers(legalBalls)` computes `Math.floor(legalBalls / 6)` and `legalBalls % 6`.
  - Example: `26` legal balls = **`"4.2"`** (4 completed overs and 2 legal balls), **not** decimal `4.2`.
- **Run Rate:**
  - `calculateRunRate(totalRuns, legalBalls)` divides total innings runs by **true legal overs** (`legalBalls / 6`).
  - Example: `39` runs in `"4.2"` overs (`26` legal balls) → `39 / (26 / 6) = 9.00`, **not** `39 / 4.2 = 9.29`.
  - When `legalBalls === 0`, run rate returns `0`.
- **Sequence Number (`seq`) vs. Over/Ball Number:**
  - `seq` is a strictly increasing per-match integer (`1, 2, 3, ...`) including both legal and illegal deliveries across both innings. Used for ordering, replay (`?since=<seq>`), and real-time catch-up.
  - `over` (`1`-based) and `ball` (`1..6`) represent cricket match notation within the current innings. Illegal deliveries stay at the current slot until a legal ball is bowled.
- **Extras & Total Runs:**
  - `totalRuns = runsBat + extras` is enforced inside `normalizeBallInput()`.
- **Innings Transitions:**
  - Innings `1` completes at `10` wickets or `maxOvers * 6` legal balls (default `20` overs / T20) → `Match.currentInnings` becomes `2`.
  - Innings `2` completes at `10` wickets, `maxOvers * 6` legal balls, or when `runs >= innings1.runs + 1` (target chased) → `Match.status` becomes `COMPLETED`.

---

## 2. Database Consistency & Concurrency

Every delivery goes through [`recordBall()`](../src/services/match.service.js) inside a PostgreSQL transaction:

```sql
SELECT id, name, team_a, team_b, status, current_innings, created_at, updated_at
FROM matches
WHERE id = $1
FOR UPDATE
```

1. **Row-level locking (`FOR UPDATE`)** serializes concurrent writers targeting the same match.
2. Sequence assignment (`lastSeq + 1`), over/ball computation, insertion, and innings/status transitions happen atomically.
3. The database unique constraint `UNIQUE (match_id, seq)` remains an extra safety net.
4. Derived scoreboard fields (`score`, `wickets`, `overs`, `runRate`) are always computed from persisted `Ball` rows — never cached stale on `Match`.
5. The optional `onBallPersisted` publisher hook executes **only after** the transaction commits, ensuring future Phase 5 Socket.IO broadcasts never emit rolled-back deliveries.

---

## 3. Simulator Architecture & Restart Safety

- [`src/simulator/deliveryGenerator.js`](../src/simulator/deliveryGenerator.js) produces weighted T20 deliveries (dots `34%`, singles `30%`, doubles `10%`, triples `2%`, fours `10%`, sixes `4%`, wides `3%`, no-balls `2%`, byes `1%`, leg-byes `1%`, wickets `3%`) and accepts an injectable `rng` function for deterministic testing.
- [`src/simulator/ballSimulator.js`](../src/simulator/ballSimulator.js):
  - `ensureDemoMatch()` creates match `id = "demo"` (`LIVE`, India vs Australia) only if missing (safe on `P2002` race).
  - Tracks active timers in an in-process `Map<matchId, state>` to prevent duplicate loops.
  - Uses an `inFlight` flag so slow database operations never cause overlapping deliveries.
  - Reads the latest persisted `seq` and `status` from PostgreSQL on every step, so restarts resume seamlessly where the match left off.
  - Stops automatically if a match reaches `COMPLETED`.
  - Exposes `setBallPublisher(fn)` so Phase 5 Socket.IO can subscribe cleanly without coupling.
  - `stopAllSimulators()` clears intervals and awaits any active transaction before `disconnectDatabase()` runs during graceful shutdown.

---

## 4. API Examples

### `GET /api/matches`
```json
{
  "matches": [
    {
      "id": "demo",
      "name": "India vs Australia — Live Demo",
      "teamA": "India",
      "teamB": "Australia",
      "status": "LIVE",
      "currentInnings": 1,
      "score": 14,
      "wickets": 0,
      "overs": "0.3",
      "runRate": 28,
      "legalBalls": 3,
      "extras": 1,
      "target": null,
      "lastSeq": 4,
      "innings1": { "...": "..." },
      "innings2": { "...": "..." }
    }
  ]
}
```

### `GET /api/matches/:id/balls?since=0&limit=200`
```json
{
  "balls": [
    {
      "id": "...",
      "matchId": "demo",
      "seq": 1,
      "innings": 1,
      "over": 1,
      "ball": 1,
      "batsman": "R. Sharma",
      "bowler": "M. Starc",
      "runsBat": 4,
      "extras": 0,
      "extrasType": "NONE",
      "totalRuns": 4,
      "isWicket": false,
      "wicketType": null,
      "playerOut": null,
      "isLegal": true,
      "createdAt": "..."
    }
  ]
}
```
- Invalid `matchId` → `400 INVALID_MATCH_ID`
- Invalid `since` (negative / non-integer) → `400 INVALID_SINCE`
- Nonexistent match → `404 MATCH_NOT_FOUND`

### `POST /api/matches/:id/simulate` (Admin Only)
Requires `Authorization: Bearer <ADMIN_JWT>`.
- Unauthenticated → `401`
- `FAN` role → `403 FORBIDDEN`
- Body: `{ "action": "step" | "start" | "stop" | "status", "intervalMs": 3000 }`

---

## 5. Service & Module Map

| File | Responsibility |
| :--- | :--- |
| `src/services/scoring.service.js` | Pure cricket calculations (`formatOvers`, `calculateRunRate`, `isLegalDelivery`, `normalizeBallInput`, `calculateInningsSummary`, `calculateMatchScoreboard`). |
| `src/services/match.service.js` | Transactional ball recording (`FOR UPDATE`), demo match ensure, scoreboard/ball queries, post-commit hook. |
| `src/simulator/deliveryGenerator.js` | Realistic weighted delivery generator with injectable RNG. |
| `src/simulator/ballSimulator.js` | Singleton simulator loop manager, non-overlapping guard, restart resumption, shutdown, publisher hook. |
| `src/validators/match.validator.js` | Strict input validation for match ID, `since`, `limit`, and simulate body. |
| `src/controllers/match.controller.js` | Thin HTTP handlers for match APIs. |
| `src/routes/match.routes.js` | Public match read routes and RBAC-protected simulation route. |
