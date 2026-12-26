import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import app from '../src/app.js';
import { connectDatabase, disconnectDatabase, prisma } from '../src/config/prisma.js';
import { MatchStatus, Role } from '../src/generated/prisma/enums.ts';
import { recordBall } from '../src/services/match.service.js';
import { stopAllSimulators } from '../src/simulator/ballSimulator.js';
import { signAccessToken } from '../src/utils/jwt.js';
import { hashPassword } from '../src/utils/password.js';

const TEST_MATCH_ID = `test_api_${Date.now()}`;
const TEST_EMPTY_MATCH_ID = `test_api_empty_${Date.now()}`;
const FAN_EMAIL = `test_api_fan_${Date.now()}@example.com`;
const ADMIN_EMAIL = `test_api_admin_${Date.now()}@example.com`;

let server;
let base;
let fanToken;
let adminToken;

describe('Match & Simulation APIs', () => {
  before(async () => {
    await connectDatabase();

    await prisma.match.createMany({
      data: [
        {
          id: TEST_MATCH_ID,
          name: 'API Test Match',
          teamA: 'Team One',
          teamB: 'Team Two',
          status: MatchStatus.LIVE,
          currentInnings: 1,
        },
        {
          id: TEST_EMPTY_MATCH_ID,
          name: 'Empty Ball Match',
          teamA: 'Team Three',
          teamB: 'Team Four',
          status: MatchStatus.UPCOMING,
          currentInnings: 1,
        },
      ],
    });

    await recordBall(TEST_MATCH_ID, { batsman: 'Batter 1', bowler: 'Bowler 1', runsBat: 4 });
    await recordBall(TEST_MATCH_ID, { batsman: 'Batter 1', bowler: 'Bowler 1', runsBat: 2 });

    const passwordHash = await hashPassword('StrongPassword123!');
    const fanUser = await prisma.user.create({
      data: { name: 'API Fan', email: FAN_EMAIL, password: passwordHash, role: Role.FAN },
    });
    const adminUser = await prisma.user.create({
      data: { name: 'API Admin', email: ADMIN_EMAIL, password: passwordHash, role: Role.ADMIN },
    });

    fanToken = signAccessToken(fanUser);
    adminToken = signAccessToken(adminUser);

    server = app.listen(0);
    base = `http://localhost:${server.address().port}`;
  });

  after(async () => {
    await stopAllSimulators();
    await new Promise((resolve) => server.close(resolve));
    await prisma.match.deleteMany({ where: { id: { in: [TEST_MATCH_ID, TEST_EMPTY_MATCH_ID] } } });
    await prisma.user.deleteMany({ where: { email: { in: [FAN_EMAIL, ADMIN_EMAIL] } } });
    await disconnectDatabase();
  });

  it('GET /api/matches returns scoreboard details', async () => {
    const res = await fetch(`${base}/api/matches`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.ok(Array.isArray(body.matches));

    const match = body.matches.find((m) => m.id === TEST_MATCH_ID);
    assert.ok(match);
    assert.equal(match.teamA, 'Team One');
    assert.equal(match.teamB, 'Team Two');
    assert.equal(match.score, 6);
    assert.equal(match.wickets, 0);
    assert.equal(match.overs, '0.2');
    assert.equal(match.runRate, 18);
    assert.equal(match.lastSeq, 2);
  });

  it('GET /api/matches/:id/balls?since=<seq> returns strictly newer balls in ascending order', async () => {
    const resAll = await fetch(`${base}/api/matches/${TEST_MATCH_ID}/balls`);
    assert.equal(resAll.status, 200);
    const allBody = await resAll.json();
    assert.deepEqual(allBody.balls.map((b) => b.seq), [1, 2]);

    const resSince = await fetch(`${base}/api/matches/${TEST_MATCH_ID}/balls?since=1`);
    assert.equal(resSince.status, 200);
    const sinceBody = await resSince.json();
    assert.deepEqual(sinceBody.balls.map((b) => b.seq), [2]);
  });

  it('GET /api/matches/:id/balls returns empty array for empty ball history', async () => {
    const res = await fetch(`${base}/api/matches/${TEST_EMPTY_MATCH_ID}/balls?since=0`);
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), { balls: [] });
  });

  it('handles invalid match ID (400), missing match (404), and invalid since (400)', async () => {
    const invalidId = await fetch(`${base}/api/matches/bad$id!/balls`);
    assert.equal(invalidId.status, 400);

    const missingMatch = await fetch(`${base}/api/matches/nonexistent_match_xyz/balls`);
    assert.equal(missingMatch.status, 404);

    const invalidSince = await fetch(`${base}/api/matches/${TEST_MATCH_ID}/balls?since=-1`);
    assert.equal(invalidSince.status, 400);

    const alphaSince = await fetch(`${base}/api/matches/${TEST_MATCH_ID}/balls?since=abc`);
    assert.equal(alphaSince.status, 400);
  });

  it('protects POST /api/matches/:id/simulate with auth and ADMIN RBAC', async () => {
    const noAuth = await fetch(`${base}/api/matches/${TEST_MATCH_ID}/simulate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'step' }),
    });
    assert.equal(noAuth.status, 401);

    const fanRes = await fetch(`${base}/api/matches/${TEST_MATCH_ID}/simulate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${fanToken}`,
      },
      body: JSON.stringify({ action: 'step' }),
    });
    assert.equal(fanRes.status, 403);

    const adminRes = await fetch(`${base}/api/matches/${TEST_MATCH_ID}/simulate`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`,
      },
      body: JSON.stringify({ action: 'step' }),
    });
    assert.equal(adminRes.status, 200);
    const adminBody = await adminRes.json();
    assert.equal(adminBody.skipped, false);
    assert.equal(adminBody.ball.seq, 3);
  });

  it('preserves GET /api/health and GET /api/health/db', async () => {
    const h = await fetch(`${base}/api/health`);
    assert.equal(h.status, 200);
    assert.deepEqual(await h.json(), { status: 'ok' });

    const d = await fetch(`${base}/api/health/db`);
    assert.equal(d.status, 200);
    assert.deepEqual(await d.json(), { status: 'ok', database: 'connected' });
  });
});
