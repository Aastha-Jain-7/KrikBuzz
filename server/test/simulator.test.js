import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { connectDatabase, disconnectDatabase, prisma } from '../src/config/prisma.js';
import { ExtrasType, MatchStatus, WicketType } from '../src/generated/prisma/enums.ts';
import {
  DEMO_MATCH_ID,
  ensureDemoMatch,
  recordBall,
  resetDemoMatch,
} from '../src/services/match.service.js';
import {
  getSimulatorStatus,
  setBallPublisher,
  setMatchResetPublisher,
  startSimulator,
  stepSimulator,
  stopAllSimulators,
  stopSimulator,
} from '../src/simulator/ballSimulator.js';

const TEST_MATCH_ID = `test_sim_${Date.now()}`;
const TEST_COMPLETED_ID = `test_sim_done_${Date.now()}`;
const TEST_INNINGS_ID = `test_sim_inn_${Date.now()}`;
const CLEANUP_IDS = [TEST_MATCH_ID, TEST_COMPLETED_ID, TEST_INNINGS_ID];

describe('Ball Simulator & Persistence Integration', () => {
  before(async () => {
    await connectDatabase();
    await prisma.match.create({
      data: {
        id: TEST_MATCH_ID,
        name: 'Simulator Test Match',
        teamA: 'Alpha',
        teamB: 'Beta',
        status: MatchStatus.LIVE,
        currentInnings: 1,
      },
    });
    await prisma.match.create({
      data: {
        id: TEST_COMPLETED_ID,
        name: 'Completed Test Match',
        teamA: 'Alpha',
        teamB: 'Beta',
        status: MatchStatus.COMPLETED,
        currentInnings: 2,
      },
    });
    await prisma.match.create({
      data: {
        id: TEST_INNINGS_ID,
        name: 'Innings Transition Test Match',
        teamA: 'Alpha',
        teamB: 'Beta',
        status: MatchStatus.LIVE,
        currentInnings: 1,
      },
    });
  });

  after(async () => {
    setBallPublisher(null);
    await stopAllSimulators();
    await prisma.match.deleteMany({ where: { id: { in: CLEANUP_IDS } } });
    await disconnectDatabase();
  });

  it('ensures demo match exists with id="demo" without duplicating', async () => {
    const first = await ensureDemoMatch();
    const second = await ensureDemoMatch();
    assert.equal(first.id, DEMO_MATCH_ID);
    assert.equal(second.id, DEMO_MATCH_ID);
    const count = await prisma.match.count({ where: { id: DEMO_MATCH_ID } });
    assert.equal(count, 1);
  });

  it('serializes concurrent ball inserts with strictly unique sequence numbers', async () => {
    const published = [];
    const onBallPersisted = (event) => {
      if (event.match.id === TEST_MATCH_ID) {
        published.push(event.ball.seq);
      }
    };

    await Promise.all([
      recordBall(TEST_MATCH_ID, { batsman: 'A1', bowler: 'B1', runsBat: 1 }, { onBallPersisted }),
      recordBall(TEST_MATCH_ID, { batsman: 'A1', bowler: 'B1', runsBat: 4 }, { onBallPersisted }),
      recordBall(TEST_MATCH_ID, { batsman: 'A2', bowler: 'B1', extras: 1, extrasType: ExtrasType.WIDE }, { onBallPersisted }),
      recordBall(TEST_MATCH_ID, { batsman: 'A2', bowler: 'B1', runsBat: 6 }, { onBallPersisted }),
      recordBall(TEST_MATCH_ID, { batsman: 'A2', bowler: 'B1', isWicket: true, wicketType: WicketType.CAUGHT }, { onBallPersisted }),
    ]);

    const balls = await prisma.ball.findMany({
      where: { matchId: TEST_MATCH_ID },
      orderBy: { seq: 'asc' },
    });
    assert.deepEqual(balls.map((b) => b.seq), [1, 2, 3, 4, 5]);
    assert.deepEqual(published.sort((a, b) => a - b), [1, 2, 3, 4, 5]);
  });

  it('prevents duplicate simulator loops and resumes sequence cleanly after stop/restart', async () => {
    const simPublished = [];
    setBallPublisher((event) => {
      if (event.match.id === TEST_MATCH_ID) {
        simPublished.push(event.ball.seq);
      }
    });

    const start1 = await startSimulator(TEST_MATCH_ID, { intervalMs: 5000, rng: () => 0.1 });
    assert.equal(start1.started, true);
    const start2 = await startSimulator(TEST_MATCH_ID, { intervalMs: 5000, rng: () => 0.1 });
    assert.equal(start2.started, false);
    assert.equal(start2.alreadyRunning, true);

    await stopSimulator(TEST_MATCH_ID);
    assert.equal(getSimulatorStatus(TEST_MATCH_ID).running, false);

    // Resume and step once -> sequence must continue at 6, not reset to 1
    const step = await stepSimulator(TEST_MATCH_ID, {
      delivery: { batsman: 'A3', bowler: 'B2', runsBat: 2 },
    });
    assert.equal(step.skipped, false);
    assert.equal(step.ball.seq, 6);
    assert.deepEqual(simPublished, [6]);
    setBallPublisher(null);
  });

  it('generates one delivery per interval without overlapping executions', async () => {
    const start = await startSimulator(TEST_MATCH_ID, { intervalMs: 500, rng: () => 0.4 });
    assert.equal(start.started, true);

    await new Promise((resolve) => setTimeout(resolve, 1300));
    await stopSimulator(TEST_MATCH_ID);

    const balls = await prisma.ball.findMany({
      where: { matchId: TEST_MATCH_ID },
      orderBy: { seq: 'asc' },
    });
    assert.ok(balls.length >= 7, `Expected at least 7 balls after 2 intervals, got ${balls.length}`);
    // Verify strictly contiguous sequence with no duplicates or gaps
    balls.forEach((b, idx) => assert.equal(b.seq, idx + 1));
  });

  it('refuses to generate balls for a completed match', async () => {
    const start = await startSimulator(TEST_COMPLETED_ID, { intervalMs: 500 });
    assert.equal(start.started, false);
    assert.equal(start.reason, 'MATCH_COMPLETED');

    const step = await stepSimulator(TEST_COMPLETED_ID);
    assert.equal(step.skipped, true);
    assert.equal(step.reason, 'MATCH_COMPLETED');
  });

  it('transitions from innings 1 to innings 2 after 1 over when maxOvers=1, then completes match', async () => {
    for (let i = 0; i < 6; i++) {
      await stepSimulator(TEST_INNINGS_ID, {
        maxOvers: 1,
        delivery: { batsman: 'A1', bowler: 'B1', runsBat: 2 }, // 12 total in inn 1
      });
    }
    const afterInn1 = await prisma.match.findUnique({ where: { id: TEST_INNINGS_ID } });
    assert.equal(afterInn1.currentInnings, 2);
    assert.equal(afterInn1.status, MatchStatus.LIVE);

    // Chase target of 13 with 3 sixes (18 runs)
    for (let i = 0; i < 3; i++) {
      await stepSimulator(TEST_INNINGS_ID, {
        maxOvers: 1,
        delivery: { batsman: 'B1', bowler: 'A1', runsBat: 6 },
      });
    }
    const afterChase = await prisma.match.findUnique({ where: { id: TEST_INNINGS_ID } });
    assert.equal(afterChase.status, MatchStatus.COMPLETED);
  });

  it('auto-cycles demo match cleanly via resetDemoMatch and rotates fixtures', async () => {
    // Snapshot existing local demo match so test leaves local DB intact
    const prevDemo = await prisma.match.findUnique({ where: { id: DEMO_MATCH_ID } });
    const prevBalls = prevDemo
      ? await prisma.ball.findMany({ where: { matchId: DEMO_MATCH_ID }, orderBy: { seq: 'asc' } })
      : [];

    try {
      const resetEvents = [];
      setMatchResetPublisher((payload) => resetEvents.push(payload));

      const beforeReset = await ensureDemoMatch();
      const firstReset = await resetDemoMatch({ maxOvers: 1 });
      assert.equal(firstReset.match.id, DEMO_MATCH_ID);
      assert.equal(firstReset.match.status, MatchStatus.LIVE);
      assert.equal(firstReset.match.currentInnings, 1);
      assert.equal(firstReset.scoreboard.lastSeq, 0);
      assert.notEqual(firstReset.match.name, beforeReset.name);

      const secondReset = await resetDemoMatch({ maxOvers: 1 });
      assert.notEqual(secondReset.match.name, firstReset.match.name);
      assert.equal(secondReset.scoreboard.score, 0);

      // Verify clean restart on a completed demo with autoCycleDemo=true
      await prisma.match.update({
        where: { id: DEMO_MATCH_ID },
        data: { status: MatchStatus.COMPLETED, currentInnings: 2 },
      });
      await startSimulator(DEMO_MATCH_ID, {
        intervalMs: 60000,
        maxOvers: 1,
        autoCycleDemo: true,
        resetDelayMs: 1000,
      });
      // Immediately stepping triggers demo auto-cycle without throwing
      const stepRes = await stepSimulator(DEMO_MATCH_ID, { maxOvers: 1 });
      assert.equal(stepRes.skipped, true);
      assert.equal(stepRes.reason, 'MATCH_COMPLETED');
      await stopSimulator(DEMO_MATCH_ID);
      setMatchResetPublisher(null);
    } finally {
      setMatchResetPublisher(null);
      await stopSimulator(DEMO_MATCH_ID);
      if (prevDemo) {
        await prisma.ball.deleteMany({ where: { matchId: DEMO_MATCH_ID } });
        await prisma.match.update({
          where: { id: DEMO_MATCH_ID },
          data: {
            name: prevDemo.name,
            teamA: prevDemo.teamA,
            teamB: prevDemo.teamB,
            status: prevDemo.status,
            currentInnings: prevDemo.currentInnings,
          },
        });
        if (prevBalls.length > 0) {
          await prisma.ball.createMany({ data: prevBalls });
        }
      }
    }
  });
});
