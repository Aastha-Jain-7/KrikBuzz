import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { io as createClient } from 'socket.io-client';
import app from '../src/app.js';
import { connectDatabase, disconnectDatabase, prisma } from '../src/config/prisma.js';
import { MatchStatus } from '../src/generated/prisma/enums.ts';
import { getMatchBallsSince, getMatchWithScore, recordBall } from '../src/services/match.service.js';
import { setBallPublisher, stepSimulator, stopAllSimulators } from '../src/simulator/ballSimulator.js';
import { createMatchStreamManager } from '../src/sockets/matchStream.js';
import { attachSocketServer } from '../src/sockets/socketServer.js';

const MATCH_A = `test_sock_a_${Date.now()}`;
const MATCH_B = `test_sock_b_${Date.now()}`;
const MATCH_RECOVERY = `test_sock_rec_${Date.now()}`;
const CLEANUP_IDS = [MATCH_A, MATCH_B, MATCH_RECOVERY];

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

const waitForEvents = (socket, eventName, predicate, timeoutMs = 4000) =>
  new Promise((resolve, reject) => {
    const collected = [];
    const timer = setTimeout(() => {
      socket.off(eventName, handler);
      reject(
        new Error(
          `Timed out waiting for "${eventName}" (got ${collected.length}: ${JSON.stringify(
            collected.map((e) => e?.ball?.seq)
          )})`
        )
      );
    }, timeoutMs);

    const handler = (payload) => {
      collected.push(payload);
      if (predicate(collected)) {
        clearTimeout(timer);
        socket.off(eventName, handler);
        resolve(collected);
      }
    };

    socket.on(eventName, handler);
  });

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const connectClient = (url, options = {}) =>
  new Promise((resolve, reject) => {
    const client = createClient(url, {
      transports: ['websocket'],
      forceNew: true,
      reconnection: false,
      ...options,
    });
    const timer = setTimeout(() => {
      client.close();
      reject(new Error('Timed out connecting Socket.IO client'));
    }, 4000);
    client.once('connect', () => {
      clearTimeout(timer);
      resolve(client);
    });
    client.once('connect_error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });

describe('Socket.IO Realtime Layer', () => {
  let httpServer;
  let socketServer;
  let baseUrl;
  const openClients = [];

  const trackClient = (client) => {
    openClients.push(client);
    return client;
  };

  before(async () => {
    await connectDatabase();

    await prisma.match.createMany({
      data: [
        { id: MATCH_A, name: 'Socket Match A', teamA: 'India', teamB: 'England', status: MatchStatus.LIVE, currentInnings: 1 },
        { id: MATCH_B, name: 'Socket Match B', teamA: 'Australia', teamB: 'South Africa', status: MatchStatus.LIVE, currentInnings: 1 },
        { id: MATCH_RECOVERY, name: 'Socket Recovery Match', teamA: 'New Zealand', teamB: 'Pakistan', status: MatchStatus.LIVE, currentInnings: 1 },
      ],
    });

    // Seed initial historical balls on MATCH_A (seq 1, 2)
    await recordBall(MATCH_A, { batsman: 'A1', bowler: 'B1', runsBat: 4 });
    await recordBall(MATCH_A, { batsman: 'A1', bowler: 'B1', runsBat: 1 });

    // Seed initial historical balls on MATCH_B (seq 1)
    await recordBall(MATCH_B, { batsman: 'X1', bowler: 'Y1', runsBat: 6 });

    httpServer = http.createServer(app);
    socketServer = attachSocketServer(httpServer, { allowedOrigins: ['http://localhost:5173'] });
    setBallPublisher(socketServer.publishBall);

    await new Promise((resolve) => httpServer.listen(0, resolve));
    baseUrl = `http://localhost:${httpServer.address().port}`;
  });

  after(async () => {
    for (const c of openClients) {
      if (c.connected) c.disconnect();
      c.close();
    }
    setBallPublisher(null);
    await stopAllSimulators();
    await socketServer.close();
    await new Promise((resolve) => httpServer.close(resolve));
    await prisma.match.deleteMany({ where: { id: { in: CLEANUP_IDS } } });
    await disconnectDatabase();
  });

  it('recovers historical balls in order on initial connection and broadcasts live balls to multiple clients', async () => {
    const client1 = trackClient(createClient(baseUrl, { transports: ['websocket'], forceNew: true, reconnection: false, query: { matchId: MATCH_A, since: '0' } }));
    const client2 = trackClient(createClient(baseUrl, { transports: ['websocket'], forceNew: true, reconnection: false, auth: { matchId: MATCH_A, since: 0 } }));

    const c1Initial = waitForEvents(client1, 'ball:new', (items) => items.length === 2);
    const c2Initial = waitForEvents(client2, 'ball:new', (items) => items.length === 2);
    const c1Sync = waitForEvent(client1, 'match:sync');
    const c2Sync = waitForEvent(client2, 'match:sync');

    const [s1, s2, b1, b2] = await Promise.all([c1Sync, c2Sync, c1Initial, c2Initial]);
    assert.equal(s1.matchId, MATCH_A);
    assert.equal(s1.recoveredCount, 2);
    assert.equal(s2.recoveredCount, 2);
    assert.deepEqual(b1.map((e) => e.ball.seq), [1, 2]);
    assert.deepEqual(b2.map((e) => e.ball.seq), [1, 2]);

    // Trigger a live ball via simulator (goes through recordBall -> post-commit setBallPublisher)
    const c1Live = waitForEvent(client1, 'ball:new');
    const c2Live = waitForEvent(client2, 'ball:new');

    const step = await stepSimulator(MATCH_A, {
      delivery: { batsman: 'A2', bowler: 'B1', runsBat: 2 },
    });
    assert.equal(step.skipped, false);
    assert.equal(step.ball.seq, 3);

    const [live1, live2] = await Promise.all([c1Live, c2Live]);
    assert.equal(live1.ball.seq, 3);
    assert.equal(live2.ball.seq, 3);
    assert.equal(live1.source, 'live');
    assert.equal(live2.source, 'live');
    assert.equal(live1.scoreboard.score, 7);

    client1.disconnect();
    client2.disconnect();
  });

  it('keeps different match rooms completely isolated', async () => {
    const clientA = trackClient(createClient(baseUrl, { transports: ['websocket'], forceNew: true, reconnection: false, query: { matchId: MATCH_A, since: '3' } }));
    const clientB = trackClient(createClient(baseUrl, { transports: ['websocket'], forceNew: true, reconnection: false, query: { matchId: MATCH_B, since: '1' } }));

    const receivedA = [];
    const receivedB = [];
    clientA.on('ball:new', (e) => receivedA.push(e));
    clientB.on('ball:new', (e) => receivedB.push(e));

    await Promise.all([waitForEvent(clientA, 'match:sync'), waitForEvent(clientB, 'match:sync')]);

    await stepSimulator(MATCH_A, { delivery: { batsman: 'A2', bowler: 'B1', runsBat: 1 } }); // A seq 4
    await stepSimulator(MATCH_B, { delivery: { batsman: 'X2', bowler: 'Y1', runsBat: 4 } }); // B seq 2
    await wait(150);

    assert.deepEqual(receivedA.map((e) => e.matchId), [MATCH_A]);
    assert.deepEqual(receivedA.map((e) => e.ball.seq), [4]);
    assert.deepEqual(receivedB.map((e) => e.matchId), [MATCH_B]);
    assert.deepEqual(receivedB.map((e) => e.ball.seq), [2]);

    clientA.disconnect();
    clientB.disconnect();
  });

  it('replays missed balls strictly after since on reconnect without duplicates', async () => {
    // Client missed seq 3 and 4; reconnects with since=2
    const client = trackClient(createClient(baseUrl, { transports: ['websocket'], forceNew: true, reconnection: false, query: { matchId: MATCH_A, since: '2' } }));
    const syncPromise = waitForEvent(client, 'match:sync');
    const recoveredPromise = waitForEvents(client, 'ball:new', (items) => items.length === 2);

    const [sync, recovered] = await Promise.all([syncPromise, recoveredPromise]);
    assert.equal(sync.since, 2);
    assert.equal(sync.recoveredCount, 2);
    assert.deepEqual(recovered.map((e) => e.ball.seq), [3, 4]);

    // Also verify duplicate publish of an already-sent seq is ignored
    const extra = [];
    client.on('ball:new', (e) => extra.push(e.ball.seq));
    socketServer.streamManager.deliverBallEvent({
      match: { id: MATCH_A },
      ball: recovered[1].ball, // duplicate seq 4
      scoreboard: sync.scoreboard,
    });
    await wait(100);
    assert.deepEqual(extra, []);

    client.disconnect();
  });

  it('buffers live balls arriving during recovery and flushes them in strict order with zero duplicates or gaps', async () => {
    // Seed balls 1 and 2 in MATCH_RECOVERY
    const ball1 = (await recordBall(MATCH_RECOVERY, { batsman: 'N1', bowler: 'P1', runsBat: 1 })).ball;
    const ball2 = (await recordBall(MATCH_RECOVERY, { batsman: 'N1', bowler: 'P1', runsBat: 4 })).ball;

    let releaseRecovery;
    const recoveryGate = new Promise((resolve) => {
      releaseRecovery = resolve;
    });
    let recoveryStarted;
    const recoveryStartedPromise = new Promise((resolve) => {
      recoveryStarted = resolve;
    });

    const delayedStreamManager = createMatchStreamManager({
      loadScoreboard: (id) => getMatchWithScore(id),
      loadBallsSince: async (id, opts) => {
        // Snapshot balls 1 & 2, then pause mid-recovery
        const rows = await getMatchBallsSince(id, opts);
        recoveryStarted();
        await recoveryGate;
        return rows;
      },
    });

    const tempServer = http.createServer(app);
    const tempSockets = attachSocketServer(tempServer, {
      allowedOrigins: ['http://localhost:5173'],
      streamManager: delayedStreamManager,
    });
    await new Promise((resolve) => tempServer.listen(0, resolve));
    const tempUrl = `http://localhost:${tempServer.address().port}`;

    const client = trackClient(
      createClient(tempUrl, {
        transports: ['websocket'],
        forceNew: true,
        reconnection: false,
        query: { matchId: MATCH_RECOVERY, since: '0' },
      })
    );
    const allBallsPromise = waitForEvents(client, 'ball:new', (items) => items.length === 4);

    // Wait until historical query is paused in flight
    await recoveryStartedPromise;

    // Persist and publish balls 3 and 4 WHILE recovery is paused.
    // Also inject a duplicate of seq 2 and seq 3 to verify dedup during buffer flush.
    const live3 = await recordBall(MATCH_RECOVERY, { batsman: 'N2', bowler: 'P1', runsBat: 6 });
    const live4 = await recordBall(MATCH_RECOVERY, { batsman: 'N2', bowler: 'P1', runsBat: 2 });

    delayedStreamManager.deliverBallEvent({ match: { id: MATCH_RECOVERY }, ball: ball2, scoreboard: live3.scoreboard });
    delayedStreamManager.deliverBallEvent(live3);
    delayedStreamManager.deliverBallEvent(live3); // duplicate
    delayedStreamManager.deliverBallEvent(live4);

    // Resume recovery
    releaseRecovery();

    const received = await allBallsPromise;
    assert.deepEqual(
      received.map((e) => e.ball.seq),
      [ball1.seq, ball2.seq, live3.ball.seq, live4.ball.seq]
    );
    assert.deepEqual(
      received.map((e) => e.source),
      ['recovery', 'recovery', 'live', 'live']
    );

    client.disconnect();
    await tempSockets.close();
    await new Promise((resolve) => tempServer.close(resolve));
  });

  it('rejects invalid match IDs, invalid since values, and missing matches cleanly', async () => {
    const client = trackClient(await connectClient(baseUrl));

    const badIdErrPromise = waitForEvent(client, 'match:error');
    const badIdAck = await new Promise((resolve) =>
      client.emit('match:join', { matchId: 'bad$match!', since: 0 }, resolve)
    );
    const badIdErr = await badIdErrPromise;
    assert.equal(badIdAck.ok, false);
    assert.equal(badIdErr.code, 'INVALID_MATCH_ID');

    const badSinceErrPromise = waitForEvent(client, 'match:error');
    const badSinceAck = await new Promise((resolve) =>
      client.emit('match:join', { matchId: MATCH_A, since: -5 }, resolve)
    );
    const badSinceErr = await badSinceErrPromise;
    assert.equal(badSinceAck.ok, false);
    assert.equal(badSinceErr.code, 'INVALID_SINCE');

    const missingErrPromise = waitForEvent(client, 'match:error');
    const missingAck = await new Promise((resolve) =>
      client.emit('match:join', { matchId: 'nonexistent_socket_match', since: 0 }, resolve)
    );
    const missingErr = await missingErrPromise;
    assert.equal(missingAck.ok, false);
    assert.equal(missingErr.code, 'MATCH_NOT_FOUND');

    client.disconnect();
  });

  it('cleans up subscriptions on disconnect and leave', async () => {
    const client = trackClient(await connectClient(baseUrl));
    const beforeCount = socketServer.getSubscriberCount(MATCH_A);

    const joinAck = await new Promise((resolve) =>
      client.emit('match:join', { matchId: MATCH_A, since: 4 }, resolve)
    );
    assert.equal(joinAck.ok, true);
    assert.equal(socketServer.getSubscriberCount(MATCH_A), beforeCount + 1);

    const leaveAck = await new Promise((resolve) =>
      client.emit('match:leave', { matchId: MATCH_A }, resolve)
    );
    assert.equal(leaveAck.ok, true);
    assert.equal(leaveAck.left, true);
    assert.equal(socketServer.getSubscriberCount(MATCH_A), beforeCount);

    // Join again and disconnect abruptly -> subscriber count returns to baseline
    await new Promise((resolve) =>
      client.emit('match:join', { matchId: MATCH_A, since: 4 }, resolve)
    );
    assert.equal(socketServer.getSubscriberCount(MATCH_A), beforeCount + 1);

    client.disconnect();
    await wait(100);
    assert.equal(socketServer.getSubscriberCount(MATCH_A), beforeCount);
  });
});
