import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { io as createSocketIoClient } from 'socket.io-client';
import WebSocket from 'ws';
import app from '../src/app.js';
import { connectDatabase, disconnectDatabase, prisma } from '../src/config/prisma.js';
import { MatchStatus } from '../src/generated/prisma/enums.ts';
import { recordBall } from '../src/services/match.service.js';
import { setBallPublisher, stepSimulator, stopAllSimulators } from '../src/simulator/ballSimulator.js';
import { attachRawWebSocketServer } from '../src/sockets/rawWsServer.js';
import { attachSocketServer } from '../src/sockets/socketServer.js';

const MATCH_ID = `test_rawws_${Date.now()}`;

const collectJsonMessages = (ws, predicate, timeoutMs = 4000) =>
  new Promise((resolve, reject) => {
    const messages = [];
    const timer = setTimeout(() => {
      reject(
        new Error(
          `Timed out waiting for WS messages (got ${messages.length}: ${JSON.stringify(
            messages.map((m) => ({ type: m.type, seq: m.seq }))
          )})`
        )
      );
    }, timeoutMs);

    const onMessage = (raw) => {
      const parsed = JSON.parse(raw.toString());
      messages.push(parsed);
      if (predicate(messages)) {
        clearTimeout(timer);
        ws.off('message', onMessage);
        resolve(messages);
      }
    };

    ws.on('message', onMessage);
  });

const waitForClose = (ws, timeoutMs = 4000) =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out waiting for WS close')), timeoutMs);
    ws.once('close', (code, reason) => {
      clearTimeout(timer);
      resolve({ code, reason: reason.toString() });
    });
  });

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

describe('Raw WebSocket /ws Compatibility Endpoint', () => {
  let httpServer;
  let socketServer;
  let rawWsServer;
  let wsBaseUrl;
  let httpBaseUrl;

  before(async () => {
    await connectDatabase();

    await prisma.match.create({
      data: {
        id: MATCH_ID,
        name: 'Raw WS Test Match',
        teamA: 'India',
        teamB: 'Australia',
        status: MatchStatus.LIVE,
        currentInnings: 1,
      },
    });

    await recordBall(MATCH_ID, { batsman: 'R. Sharma', bowler: 'M. Starc', runsBat: 4 });
    await recordBall(MATCH_ID, { batsman: 'R. Sharma', bowler: 'M. Starc', runsBat: 1 });

    httpServer = http.createServer(app);
    socketServer = attachSocketServer(httpServer, { allowedOrigins: ['http://localhost:5173'] });
    rawWsServer = attachRawWebSocketServer(httpServer, {
      streamManager: socketServer.streamManager,
      path: '/ws',
    });
    setBallPublisher(socketServer.publishBall);

    await new Promise((resolve) => httpServer.listen(0, resolve));
    const port = httpServer.address().port;
    wsBaseUrl = `ws://localhost:${port}/ws`;
    httpBaseUrl = `http://localhost:${port}`;
  });

  after(async () => {
    setBallPublisher(null);
    await stopAllSimulators();
    await rawWsServer.close();
    await socketServer.close();
    await new Promise((resolve) => httpServer.close(resolve));
    await prisma.match.deleteMany({ where: { id: MATCH_ID } });
    await disconnectDatabase();
  });

  it('recovers historical balls as {"type":"ball","seq":<n>} in ascending order and delivers live balls', async () => {
    const ws = new WebSocket(`${wsBaseUrl}?matchId=${MATCH_ID}&since=0`);
    const initial = await collectJsonMessages(
      ws,
      (msgs) => msgs.filter((m) => m.type === 'ball').length === 2
    );

    const syncMsg = initial.find((m) => m.type === 'sync');
    assert.ok(syncMsg);
    const ballMsgs = initial.filter((m) => m.type === 'ball');
    assert.deepEqual(ballMsgs.map((m) => m.seq), [1, 2]);
    assert.equal(ballMsgs[0].type, 'ball');
    assert.equal(ballMsgs[0].source, 'recovery');

    // Trigger live ball via simulator
    const livePromise = collectJsonMessages(ws, (msgs) => msgs.some((m) => m.type === 'ball' && m.seq === 3));
    await stepSimulator(MATCH_ID, { delivery: { batsman: 'V. Kohli', bowler: 'M. Starc', runsBat: 6 } });
    const [liveMsg] = await livePromise;

    assert.equal(liveMsg.type, 'ball');
    assert.equal(liveMsg.seq, 3);
    assert.equal(liveMsg.source, 'live');
    assert.equal(liveMsg.scoreboard.score, 11);

    ws.close();
    await waitForClose(ws);
  });

  it('replays missed balls strictly after since on reconnect with no duplicates or gaps', async () => {
    // Bowl seq 4 before reconnecting
    await stepSimulator(MATCH_ID, { delivery: { batsman: 'V. Kohli', bowler: 'M. Starc', runsBat: 2 } });

    const ws = new WebSocket(`${wsBaseUrl}?matchId=${MATCH_ID}&since=2`);
    const msgs = await collectJsonMessages(
      ws,
      (items) => items.filter((m) => m.type === 'ball').length === 2
    );

    const seqs = msgs.filter((m) => m.type === 'ball').map((m) => m.seq);
    assert.deepEqual(seqs, [3, 4]);

    // Inject duplicate seq 4 -> must be dropped
    const extras = [];
    ws.on('message', (raw) => {
      const m = JSON.parse(raw.toString());
      if (m.type === 'ball') extras.push(m.seq);
    });
    const lastBall = msgs.find((m) => m.type === 'ball' && m.seq === 4).ball;
    socketServer.streamManager.deliverBallEvent({ match: { id: MATCH_ID }, ball: lastBall, scoreboard: null });
    await wait(100);
    assert.deepEqual(extras, []);

    ws.close();
    await waitForClose(ws);
  });

  it('coexists cleanly with Socket.IO on the same HTTP server', async () => {
    const sioClient = createSocketIoClient(httpBaseUrl, {
      transports: ['websocket'],
      forceNew: true,
      reconnection: false,
      query: { matchId: MATCH_ID, since: '4' },
    });
    const ws = new WebSocket(`${wsBaseUrl}?matchId=${MATCH_ID}&since=4`);

    const sioLive = new Promise((resolve) => sioClient.once('ball:new', resolve));
    const wsLive = collectJsonMessages(ws, (msgs) => msgs.some((m) => m.type === 'ball' && m.seq === 5));

    await Promise.all([
      new Promise((resolve) => sioClient.once('match:sync', resolve)),
      collectJsonMessages(ws, (msgs) => msgs.some((m) => m.type === 'sync')),
    ]);

    await stepSimulator(MATCH_ID, { delivery: { batsman: 'V. Kohli', bowler: 'M. Starc', runsBat: 1 } });

    const [sioEvent, wsEvents] = await Promise.all([sioLive, wsLive]);
    const wsBall5 = wsEvents.find((m) => m.type === 'ball' && m.seq === 5);
    assert.equal(sioEvent.ball.seq, 5);
    assert.ok(wsBall5);
    assert.equal(wsBall5.type, 'ball');
    assert.equal(wsBall5.seq, 5);

    sioClient.disconnect();
    ws.close();
    await waitForClose(ws);
  });

  it('rejects invalid matchId, invalid since, and nonexistent match cleanly', async () => {
    const badIdWs = new WebSocket(`${wsBaseUrl}?matchId=bad$id!&since=0`);
    const badIdMsgs = await collectJsonMessages(badIdWs, (m) => m.length === 1);
    assert.equal(badIdMsgs[0].type, 'error');
    assert.equal(badIdMsgs[0].code, 'INVALID_MATCH_ID');
    const badIdClose = await waitForClose(badIdWs);
    assert.equal(badIdClose.code, 1008);

    const badSinceWs = new WebSocket(`${wsBaseUrl}?matchId=${MATCH_ID}&since=-1`);
    const badSinceMsgs = await collectJsonMessages(badSinceWs, (m) => m.length === 1);
    assert.equal(badSinceMsgs[0].type, 'error');
    assert.equal(badSinceMsgs[0].code, 'INVALID_SINCE');
    const badSinceClose = await waitForClose(badSinceWs);
    assert.equal(badSinceClose.code, 1008);

    const missingWs = new WebSocket(`${wsBaseUrl}?matchId=nonexistent_ws_match&since=0`);
    const missingMsgs = await collectJsonMessages(missingWs, (m) => m.length === 1);
    assert.equal(missingMsgs[0].type, 'error');
    assert.equal(missingMsgs[0].code, 'MATCH_NOT_FOUND');
    const missingClose = await waitForClose(missingWs);
    assert.equal(missingClose.code, 1008);
  });

  it('cleans up subscription from streamManager on disconnect', async () => {
    const beforeCount = socketServer.getSubscriberCount(MATCH_ID);
    const ws = new WebSocket(`${wsBaseUrl}?matchId=${MATCH_ID}&since=5`);
    await collectJsonMessages(ws, (msgs) => msgs.some((m) => m.type === 'sync'));
    assert.equal(socketServer.getSubscriberCount(MATCH_ID), beforeCount + 1);

    ws.close();
    await waitForClose(ws);
    await wait(80);
    assert.equal(socketServer.getSubscriberCount(MATCH_ID), beforeCount);
  });
});
