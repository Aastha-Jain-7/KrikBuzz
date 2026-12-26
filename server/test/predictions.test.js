import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { io as createClient } from 'socket.io-client';
import app from '../src/app.js';
import { connectDatabase, disconnectDatabase, prisma } from '../src/config/prisma.js';
import { setPredictionEventEmitter } from '../src/controllers/prediction.controller.js';
import { ExtrasType, MatchStatus, PredictionBucket, Role } from '../src/generated/prisma/enums.ts';
import { recordBall } from '../src/services/match.service.js';
import {
  POINTS_ADJACENT,
  POINTS_EXACT,
  POINTS_OTHER,
  calculatePredictionPoints,
  classifyOverRuns,
  finalizeOverPredictions,
  processPostCommitBallForPredictions,
} from '../src/services/prediction.service.js';
import { setBallPublisher, stopAllSimulators } from '../src/simulator/ballSimulator.js';
import { attachSocketServer } from '../src/sockets/socketServer.js';
import { signAccessToken } from '../src/utils/jwt.js';
import { hashPassword } from '../src/utils/password.js';

const TS = Date.now();
const MATCH_MAIN = `test_pred_main_${TS}`;
const MATCH_RT = `test_pred_rt_${TS}`;
const CLEANUP_MATCHES = [MATCH_MAIN, MATCH_RT];

const FAN1_EMAIL = `test_pred_fan1_${TS}@example.com`;
const FAN2_EMAIL = `test_pred_fan2_${TS}@example.com`;
const FAN3_EMAIL = `test_pred_fan3_${TS}@example.com`;
const FAN4_EMAIL = `test_pred_fan4_${TS}@example.com`;
const ADMIN_EMAIL = `test_pred_admin_${TS}@example.com`;
const CLEANUP_EMAILS = [FAN1_EMAIL, FAN2_EMAIL, FAN3_EMAIL, FAN4_EMAIL, ADMIN_EMAIL];

const waitForEvent = (socket, eventName, timeoutMs = 4000) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for socket event "${eventName}"`));
    }, timeoutMs);
    socket.once(eventName, (payload) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

describe('Predictions & Leaderboard System', () => {
  let httpServer;
  let socketServer;
  let baseUrl;
  let fan1, fan2, fan3, fan4, admin;
  let fan1Token, fan2Token, fan3Token, fan4Token, adminToken;
  const lockedOversCache = new Set();

  before(async () => {
    await connectDatabase();

    await prisma.match.createMany({
      data: [
        { id: MATCH_MAIN, name: 'Prediction Test Match', teamA: 'India', teamB: 'Australia', status: MatchStatus.LIVE, currentInnings: 1 },
        { id: MATCH_RT, name: 'Prediction Realtime Match', teamA: 'England', teamB: 'Pakistan', status: MatchStatus.LIVE, currentInnings: 1 },
      ],
    });

    const passwordHash = await hashPassword('StrongPassword123!');
    [fan1, fan2, fan3, fan4, admin] = await Promise.all([
      prisma.user.create({ data: { name: 'Alpha Fan', email: FAN1_EMAIL, password: passwordHash, role: Role.FAN } }),
      prisma.user.create({ data: { name: 'Beta Fan', email: FAN2_EMAIL, password: passwordHash, role: Role.FAN } }),
      prisma.user.create({ data: { name: 'Gamma Fan', email: FAN3_EMAIL, password: passwordHash, role: Role.FAN } }),
      prisma.user.create({ data: { name: 'Delta Fan', email: FAN4_EMAIL, password: passwordHash, role: Role.FAN } }),
      prisma.user.create({ data: { name: 'Match Admin', email: ADMIN_EMAIL, password: passwordHash, role: Role.ADMIN } }),
    ]);

    fan1Token = signAccessToken(fan1);
    fan2Token = signAccessToken(fan2);
    fan3Token = signAccessToken(fan3);
    fan4Token = signAccessToken(fan4);
    adminToken = signAccessToken(admin);

    httpServer = http.createServer(app);
    socketServer = attachSocketServer(httpServer, { allowedOrigins: ['http://localhost:5173'] });
    setPredictionEventEmitter(socketServer.emitPredictionSubmitted);
    setBallPublisher((event) => {
      socketServer.publishBall(event);
      queueMicrotask(() => {
        processPostCommitBallForPredictions(event, {
          lockedOversCache,
          onPredictionsLocked: socketServer.emitPredictionsLocked,
          onPredictionsFinalized: socketServer.emitPredictionsFinalized,
          onLeaderboardUpdated: socketServer.emitLeaderboardUpdated,
        }).catch(() => {});
      });
    });

    await new Promise((resolve) => httpServer.listen(0, resolve));
    baseUrl = `http://localhost:${httpServer.address().port}`;
  });

  after(async () => {
    setBallPublisher(null);
    setPredictionEventEmitter(null);
    await stopAllSimulators();
    await socketServer.close();
    await new Promise((resolve) => httpServer.close(resolve));
    await prisma.match.deleteMany({ where: { id: { in: CLEANUP_MATCHES } } });
    await prisma.user.deleteMany({ where: { email: { in: CLEANUP_EMAILS } } });
    await disconnectDatabase();
  });

  it('classifies run totals into exact buckets and awards 10 / 3 / 0 points correctly', () => {
    assert.equal(classifyOverRuns(0), PredictionBucket.RUNS_0_5);
    assert.equal(classifyOverRuns(5), PredictionBucket.RUNS_0_5);
    assert.equal(classifyOverRuns(6), PredictionBucket.RUNS_6_10);
    assert.equal(classifyOverRuns(10), PredictionBucket.RUNS_6_10);
    assert.equal(classifyOverRuns(11), PredictionBucket.RUNS_11_PLUS);
    assert.equal(classifyOverRuns(24), PredictionBucket.RUNS_11_PLUS);

    // Exact
    assert.equal(calculatePredictionPoints(PredictionBucket.RUNS_0_5, PredictionBucket.RUNS_0_5), POINTS_EXACT);
    assert.equal(calculatePredictionPoints(PredictionBucket.RUNS_6_10, PredictionBucket.RUNS_6_10), POINTS_EXACT);
    assert.equal(calculatePredictionPoints(PredictionBucket.RUNS_11_PLUS, PredictionBucket.RUNS_11_PLUS), POINTS_EXACT);

    // Adjacent
    assert.equal(calculatePredictionPoints(PredictionBucket.RUNS_0_5, PredictionBucket.RUNS_6_10), POINTS_ADJACENT);
    assert.equal(calculatePredictionPoints(PredictionBucket.RUNS_6_10, PredictionBucket.RUNS_0_5), POINTS_ADJACENT);
    assert.equal(calculatePredictionPoints(PredictionBucket.RUNS_6_10, PredictionBucket.RUNS_11_PLUS), POINTS_ADJACENT);
    assert.equal(calculatePredictionPoints(PredictionBucket.RUNS_11_PLUS, PredictionBucket.RUNS_6_10), POINTS_ADJACENT);

    // Incorrect (non-adjacent)
    assert.equal(calculatePredictionPoints(PredictionBucket.RUNS_0_5, PredictionBucket.RUNS_11_PLUS), POINTS_OTHER);
    assert.equal(calculatePredictionPoints(PredictionBucket.RUNS_11_PLUS, PredictionBucket.RUNS_0_5), POINTS_OTHER);
  });

  it('enforces auth (401), FAN role (403 for ADMIN), and input validation (400/404)', async () => {
    const noAuth = await fetch(`${baseUrl}/api/matches/${MATCH_MAIN}/predictions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ innings: 1, over: 1, bucket: '6-10' }),
    });
    assert.equal(noAuth.status, 401);

    const adminAttempt = await fetch(`${baseUrl}/api/matches/${MATCH_MAIN}/predictions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ innings: 1, over: 1, bucket: '6-10' }),
    });
    assert.equal(adminAttempt.status, 403);

    const badBucket = await fetch(`${baseUrl}/api/matches/${MATCH_MAIN}/predictions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fan1Token}` },
      body: JSON.stringify({ innings: 1, over: 1, bucket: '20+' }),
    });
    assert.equal(badBucket.status, 400);

    const badOver = await fetch(`${baseUrl}/api/matches/${MATCH_MAIN}/predictions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fan1Token}` },
      body: JSON.stringify({ innings: 1, over: 0, bucket: '0-5' }),
    });
    assert.equal(badOver.status, 400);

    const badInnings = await fetch(`${baseUrl}/api/matches/${MATCH_MAIN}/predictions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fan1Token}` },
      body: JSON.stringify({ innings: 3, over: 1, bucket: '0-5' }),
    });
    assert.equal(badInnings.status, 400);

    const missingMatch = await fetch(`${baseUrl}/api/matches/nonexistent_pred_match/predictions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fan1Token}` },
      body: JSON.stringify({ innings: 1, over: 1, bucket: '6-10' }),
    });
    assert.equal(missingMatch.status, 404);
  });

  it('accepts valid predictions, rejects duplicates, and handles simultaneous submissions safely', async () => {
    // Fan 1 predicts 11+ (will be exact)
    const r1 = await fetch(`${baseUrl}/api/matches/${MATCH_MAIN}/predictions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fan1Token}` },
      body: JSON.stringify({ innings: 1, over: 1, bucket: '11+' }),
    });
    assert.equal(r1.status, 201);
    const body1 = await r1.json();
    assert.equal(body1.prediction.bucket, '11+');
    assert.equal(body1.prediction.innings, 1);
    assert.equal(body1.prediction.over, 1);

    // Sequential duplicate rejected
    const dup = await fetch(`${baseUrl}/api/matches/${MATCH_MAIN}/predictions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fan1Token}` },
      body: JSON.stringify({ innings: 1, over: 1, bucket: '0-5' }),
    });
    assert.equal(dup.status, 409);
    const dupBody = await dup.json();
    assert.equal(dupBody.code, 'PREDICTION_ALREADY_EXISTS');

    // Simultaneous submissions by Fan 2 for the same (match, innings, over)
    const concurrent = await Promise.all([
      fetch(`${baseUrl}/api/matches/${MATCH_MAIN}/predictions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fan2Token}` },
        body: JSON.stringify({ innings: 1, over: 1, bucket: '6-10' }),
      }),
      fetch(`${baseUrl}/api/matches/${MATCH_MAIN}/predictions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fan2Token}` },
        body: JSON.stringify({ innings: 1, over: 1, bucket: '6-10' }),
      }),
      fetch(`${baseUrl}/api/matches/${MATCH_MAIN}/predictions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fan2Token}` },
        body: JSON.stringify({ innings: 1, over: 1, bucket: '6-10' }),
      }),
    ]);
    const statuses = concurrent.map((r) => r.status).sort();
    assert.deepEqual(statuses, [201, 409, 409]);

    // Fan 3 predicts 0-5 (will score 0)
    const r3 = await fetch(`${baseUrl}/api/matches/${MATCH_MAIN}/predictions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fan3Token}` },
      body: JSON.stringify({ innings: 1, over: 1, bucket: '0-5' }),
    });
    assert.equal(r3.status, 201);

    // Fan 4 also predicts 11+ (will tie Fan 1 with 10 points)
    const r4 = await fetch(`${baseUrl}/api/matches/${MATCH_MAIN}/predictions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fan4Token}` },
      body: JSON.stringify({ innings: 1, over: 1, bucket: '11+' }),
    });
    assert.equal(r4.status, 201);
  });

  it('locks over on very first delivery (even a wide) while keeping future overs open', async () => {
    // Bowl an illegal delivery (WIDE, 1 extra run) as first delivery of over 1
    await recordBall(MATCH_MAIN, {
      batsman: 'Batter 1',
      bowler: 'Bowler 1',
      extras: 1,
      extrasType: ExtrasType.WIDE,
    });

    // Attempting to predict over 1 now MUST fail with OVER_LOCKED
    const lockedRes = await fetch(`${baseUrl}/api/matches/${MATCH_MAIN}/predictions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fan1Token}` },
      body: JSON.stringify({ innings: 1, over: 1, bucket: '0-5' }),
    });
    assert.equal(lockedRes.status, 409);
    const lockedBody = await lockedRes.json();
    assert.equal(lockedBody.code, 'OVER_LOCKED');

    // Over 2 has NOT started yet, so it MUST still accept predictions
    const over2Res = await fetch(`${baseUrl}/api/matches/${MATCH_MAIN}/predictions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fan1Token}` },
      body: JSON.stringify({ innings: 1, over: 2, bucket: '6-10' }),
    });
    assert.equal(over2Res.status, 201);
  });

  it('does not score an incomplete over prematurely, includes extras when complete, and scores idempotently', async () => {
    // So far over 1 has: 1 wide (1 run, illegal)
    // Add 1 no-ball with 4 bat runs (5 runs, illegal) + 5 legal balls (0, 1, 2, 1, 1 = 5 runs)
    // Total deliveries = 7, legal = 5, total runs = 11 -> STILL INCOMPLETE!
    await recordBall(MATCH_MAIN, { batsman: 'Batter 1', bowler: 'Bowler 1', runsBat: 4, extras: 1, extrasType: ExtrasType.NO_BALL });
    await recordBall(MATCH_MAIN, { batsman: 'Batter 1', bowler: 'Bowler 1', runsBat: 0 });
    await recordBall(MATCH_MAIN, { batsman: 'Batter 1', bowler: 'Bowler 1', runsBat: 1 });
    await recordBall(MATCH_MAIN, { batsman: 'Batter 1', bowler: 'Bowler 1', runsBat: 2 });
    await recordBall(MATCH_MAIN, { batsman: 'Batter 1', bowler: 'Bowler 1', runsBat: 1 });
    await recordBall(MATCH_MAIN, { batsman: 'Batter 1', bowler: 'Bowler 1', runsBat: 1 });

    const premature = await finalizeOverPredictions(MATCH_MAIN, 1, 1);
    assert.equal(premature.finalized, false);
    assert.equal(premature.reason, 'OVER_IN_PROGRESS');
    assert.equal(premature.scoredCount, 0);

    // 6th legal ball (1 bye -> 12 total runs => bucket "11+")
    await recordBall(MATCH_MAIN, { batsman: 'Batter 1', bowler: 'Bowler 1', extras: 1, extrasType: ExtrasType.BYE });

    const [firstRun, secondRun] = await Promise.all([
      finalizeOverPredictions(MATCH_MAIN, 1, 1),
      finalizeOverPredictions(MATCH_MAIN, 1, 1),
    ]);

    const finalized = [firstRun, secondRun].filter((r) => r.finalized);
    const skipped = [firstRun, secondRun].filter((r) => !r.finalized);
    assert.equal(finalized.length, 1);
    assert.equal(skipped.length, 1);
    assert.equal(finalized[0].actualRuns, 12);
    assert.equal(finalized[0].actualBucket, '11+');
    assert.equal(finalized[0].scoredCount, 4);
    assert.equal(skipped[0].alreadyScored, true);

    // Calling a third time must remain a safe no-op
    const thirdRun = await finalizeOverPredictions(MATCH_MAIN, 1, 1);
    assert.equal(thirdRun.finalized, false);
    assert.equal(thirdRun.alreadyScored, true);
    assert.equal(thirdRun.scoredCount, 0);
  });

  it('returns ranked leaderboard with ties, zero-point users, and zero leaked private fields', async () => {
    const res = await fetch(`${baseUrl}/api/matches/${MATCH_MAIN}/leaderboard`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.matchId, MATCH_MAIN);
    assert.equal(body.leaderboard.length, 4);

    // Fan 1 (Alpha) and Fan 4 (Delta) tied at 10 -> both rank 1
    assert.equal(body.leaderboard[0].name, 'Alpha Fan');
    assert.equal(body.leaderboard[0].rank, 1);
    assert.equal(body.leaderboard[0].totalPoints, 10);
    assert.equal(body.leaderboard[0].correctPredictions, 1);
    assert.equal(body.leaderboard[0].totalPredictions, 2); // over 1 + over 2

    assert.equal(body.leaderboard[1].name, 'Delta Fan');
    assert.equal(body.leaderboard[1].rank, 1);
    assert.equal(body.leaderboard[1].totalPoints, 10);
    assert.equal(body.leaderboard[1].correctPredictions, 1);
    assert.equal(body.leaderboard[1].totalPredictions, 1);

    // Fan 2 (Beta) predicted 6-10 (adjacent to 11+) -> 3 points, rank 3 (standard competition ranking)
    assert.equal(body.leaderboard[2].name, 'Beta Fan');
    assert.equal(body.leaderboard[2].rank, 3);
    assert.equal(body.leaderboard[2].totalPoints, 3);
    assert.equal(body.leaderboard[2].correctPredictions, 0);

    // Fan 3 (Gamma) predicted 0-5 (opposite to 11+) -> 0 points, rank 4
    assert.equal(body.leaderboard[3].name, 'Gamma Fan');
    assert.equal(body.leaderboard[3].rank, 4);
    assert.equal(body.leaderboard[3].totalPoints, 0);
    assert.equal(body.leaderboard[3].correctPredictions, 0);

    // Ensure no private user data is ever exposed
    for (const entry of body.leaderboard) {
      assert.equal('email' in entry, false);
      assert.equal('password' in entry, false);
      assert.equal('role' in entry, false);
    }

    const missing = await fetch(`${baseUrl}/api/matches/nonexistent_lb_match/leaderboard`);
    assert.equal(missing.status, 404);
  });

  it('emits realtime prediction:submitted, predictions:locked, predictions:finalized, and leaderboard:updated', async () => {
    const client = createClient(baseUrl, {
      transports: ['websocket'],
      forceNew: true,
      reconnection: false,
      query: { matchId: MATCH_RT, since: '0' },
    });
    await waitForEvent(client, 'match:sync');

    const submittedPromise = waitForEvent(client, 'prediction:submitted');
    const predRes = await fetch(`${baseUrl}/api/matches/${MATCH_RT}/predictions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fan1Token}` },
      body: JSON.stringify({ innings: 1, over: 1, bucket: '6-10' }),
    });
    assert.equal(predRes.status, 201);
    const submitted = await submittedPromise;
    assert.equal(submitted.matchId, MATCH_RT);
    assert.equal(submitted.innings, 1);
    assert.equal(submitted.over, 1);
    assert.equal(submitted.bucket, '6-10');

    // First delivery triggers predictions:locked
    const lockedPromise = waitForEvent(client, 'predictions:locked');
    const finalizedEvents = [];
    const leaderboardEvents = [];
    client.on('predictions:finalized', (e) => finalizedEvents.push(e));
    client.on('leaderboard:updated', (e) => leaderboardEvents.push(e));

    const hook = (event) => {
      socketServer.publishBall(event);
      queueMicrotask(() => {
        processPostCommitBallForPredictions(event, {
          lockedOversCache,
          onPredictionsLocked: socketServer.emitPredictionsLocked,
          onPredictionsFinalized: socketServer.emitPredictionsFinalized,
          onLeaderboardUpdated: socketServer.emitLeaderboardUpdated,
        }).catch(() => {});
      });
    };

    await recordBall(MATCH_RT, { batsman: 'E1', bowler: 'P1', runsBat: 2 }, { onBallPersisted: hook });
    const locked = await lockedPromise;
    assert.equal(locked.matchId, MATCH_RT);
    assert.equal(locked.innings, 1);
    assert.equal(locked.over, 1);

    // Remaining 5 legal balls (total = 2 + 1 + 2 + 1 + 1 + 0 = 7 runs => bucket "6-10", exact = 10 pts)
    await recordBall(MATCH_RT, { batsman: 'E1', bowler: 'P1', runsBat: 1 }, { onBallPersisted: hook });
    await recordBall(MATCH_RT, { batsman: 'E1', bowler: 'P1', runsBat: 2 }, { onBallPersisted: hook });
    await recordBall(MATCH_RT, { batsman: 'E1', bowler: 'P1', runsBat: 1 }, { onBallPersisted: hook });
    await recordBall(MATCH_RT, { batsman: 'E1', bowler: 'P1', runsBat: 1 }, { onBallPersisted: hook });

    // Confirm not finalized yet after 5 legal balls
    await wait(120);
    assert.equal(finalizedEvents.length, 0);

    const finalizedPromise = waitForEvent(client, 'predictions:finalized');
    const leaderboardPromise = waitForEvent(client, 'leaderboard:updated');
    await recordBall(MATCH_RT, { batsman: 'E1', bowler: 'P1', runsBat: 0 }, { onBallPersisted: hook });

    const [finalized, lbUpdate] = await Promise.all([finalizedPromise, leaderboardPromise]);
    assert.equal(finalized.actualRuns, 7);
    assert.equal(finalized.actualBucket, '6-10');
    assert.equal(finalized.scoredCount, 1);
    assert.equal(lbUpdate.leaderboard[0].totalPoints, 10);

    // Re-running finalization must NOT emit duplicate leaderboard updates
    await wait(150);
    assert.equal(finalizedEvents.length, 1);
    assert.equal(leaderboardEvents.length, 1);

    client.disconnect();
  });
});
