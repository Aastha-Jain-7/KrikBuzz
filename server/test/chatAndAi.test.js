import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { io as createClient } from 'socket.io-client';
import app from '../src/app.js';
import { connectDatabase, disconnectDatabase, prisma } from '../src/config/prisma.js';
import {
  setAskAnswerOverride,
  setChatEventEmitter,
  setChatModeratorOverride,
} from '../src/controllers/chat.controller.js';
import { MatchStatus, Role } from '../src/generated/prisma/enums.ts';
import { generateWithGemini, moderateChatMessage } from '../src/services/ai.service.js';
import { recordBall } from '../src/services/match.service.js';
import { getMatchInningsSummary, processBallCommentary } from '../src/services/matchAssistant.service.js';
import { attachSocketServer } from '../src/sockets/socketServer.js';
import { AppError } from '../src/utils/AppError.js';
import { signAccessToken } from '../src/utils/jwt.js';
import { hashPassword } from '../src/utils/password.js';

const TS = Date.now();
const MATCH_ID = `test_chat_${TS}`;
const EMPTY_MATCH_ID = `test_chat_empty_${TS}`;
const FAN_EMAIL = `test_chat_fan_${TS}@example.com`;
const OTHER_EMAIL = `test_chat_other_${TS}@example.com`;
const ADMIN_EMAIL = `test_chat_admin_${TS}@example.com`;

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

describe('Chat, AI Moderation, Commentary & Ask the Match', () => {
  let httpServer;
  let socketServer;
  let baseUrl;
  let fanUser;
  let otherUser;
  let fanToken;
  let otherToken;
  let adminToken;
  let sampleBall;

  before(async () => {
    await connectDatabase();

    await prisma.match.createMany({
      data: [
        { id: MATCH_ID, name: 'Chat AI Test Match', teamA: 'India', teamB: 'New Zealand', status: MatchStatus.LIVE, currentInnings: 1 },
        { id: EMPTY_MATCH_ID, name: 'Empty AI Test Match', teamA: 'Sri Lanka', teamB: 'Bangladesh', status: MatchStatus.UPCOMING, currentInnings: 1 },
      ],
    });

    const recorded = await recordBall(MATCH_ID, { batsman: 'V. Kohli', bowler: 'T. Boult', runsBat: 4 });
    sampleBall = recorded;

    const passwordHash = await hashPassword('StrongPassword123!');
    [fanUser, otherUser] = await Promise.all([
      prisma.user.create({ data: { name: 'Chat Fan', email: FAN_EMAIL, password: passwordHash, role: Role.FAN } }),
      prisma.user.create({ data: { name: 'Other Fan', email: OTHER_EMAIL, password: passwordHash, role: Role.FAN } }),
    ]);
    const adminUser = await prisma.user.create({
      data: { name: 'Chat Admin', email: ADMIN_EMAIL, password: passwordHash, role: Role.ADMIN },
    });

    fanToken = signAccessToken(fanUser);
    otherToken = signAccessToken(otherUser);
    adminToken = signAccessToken(adminUser);

    httpServer = http.createServer(app);
    socketServer = attachSocketServer(httpServer, { allowedOrigins: ['http://localhost:5173'] });
    setChatEventEmitter(socketServer.emitChatMessage);

    await new Promise((resolve) => httpServer.listen(0, resolve));
    baseUrl = `http://localhost:${httpServer.address().port}`;
  });

  after(async () => {
    setChatEventEmitter(null);
    setChatModeratorOverride(null);
    setAskAnswerOverride(null);
    await socketServer.close();
    await new Promise((resolve) => httpServer.close(resolve));
    await prisma.match.deleteMany({ where: { id: { in: [MATCH_ID, EMPTY_MATCH_ID] } } });
    await prisma.user.deleteMany({ where: { email: { in: [FAN_EMAIL, OTHER_EMAIL, ADMIN_EMAIL] } } });
    await disconnectDatabase();
  });

  it('supports GET /api/auth/me for authenticated users and rejects unauthenticated requests', async () => {
    const noAuth = await fetch(`${baseUrl}/api/auth/me`);
    assert.equal(noAuth.status, 401);

    const ok = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${fanToken}` },
    });
    assert.equal(ok.status, 200);
    const body = await ok.json();
    assert.equal(body.user.id, fanUser.id);
    assert.equal(body.user.role, 'FAN');
    assert.equal('password' in body.user, false);
  });

  it('enforces auth, FAN RBAC, and validation on POST /api/matches/:id/chat', async () => {
    const unauth = await fetch(`${baseUrl}/api/matches/${MATCH_ID}/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'Hello!' }),
    });
    assert.equal(unauth.status, 401);

    const adminPost = await fetch(`${baseUrl}/api/matches/${MATCH_ID}/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ text: 'Admin trying to chat' }),
    });
    assert.equal(adminPost.status, 403);

    const emptyText = await fetch(`${baseUrl}/api/matches/${MATCH_ID}/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fanToken}` },
      body: JSON.stringify({ text: '   ' }),
    });
    assert.equal(emptyText.status, 400);

    const tooLong = await fetch(`${baseUrl}/api/matches/${MATCH_ID}/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fanToken}` },
      body: JSON.stringify({ text: 'a'.repeat(301) }),
    });
    assert.equal(tooLong.status, 400);
  });

  it('rejects abusive content with HTTP 422 and never persists or broadcasts it', async () => {
    setChatModeratorOverride(async () => ({
      allowed: false,
      reason: 'Abusive language is not allowed',
    }));

    const res = await fetch(`${baseUrl}/api/matches/${MATCH_ID}/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fanToken}` },
      body: JSON.stringify({ text: 'abusive placeholder message' }),
    });
    assert.equal(res.status, 422);
    const body = await res.json();
    assert.equal(body.code, 'CHAT_MODERATED');

    const count = await prisma.chatMessage.count({ where: { matchId: MATCH_ID } });
    assert.equal(count, 0);
  });

  it('persists accepted messages, prevents impersonation, broadcasts via Socket.IO, and paginates history', async () => {
    setChatModeratorOverride(async () => ({ allowed: true, reason: 'OK' }));

    const client = createClient(baseUrl, {
      transports: ['websocket'],
      forceNew: true,
      reconnection: false,
      query: { matchId: MATCH_ID, since: '0' },
    });
    await waitForEvent(client, 'match:sync');

    const chatEventPromise = waitForEvent(client, 'chat:message');
    const res = await fetch(`${baseUrl}/api/matches/${MATCH_ID}/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fanToken}` },
      // Attempt to impersonate otherUser via body.userId
      body: JSON.stringify({ text: 'What a cover drive!', userId: otherUser.id }),
    });
    assert.equal(res.status, 201);
    const body = await res.json();
    assert.equal(body.message.userId, fanUser.id);
    assert.equal(body.message.senderName, 'Chat Fan');

    const broadcast = await chatEventPromise;
    assert.equal(broadcast.id, body.message.id);
    assert.equal(broadcast.userId, fanUser.id);
    assert.equal(broadcast.text, 'What a cover drive!');

    // GET chat history
    const histRes = await fetch(`${baseUrl}/api/matches/${MATCH_ID}/chat?limit=10`);
    assert.equal(histRes.status, 200);
    const hist = await histRes.json();
    assert.equal(hist.messages.length, 1);
    assert.equal(hist.messages[0].text, 'What a cover drive!');

    client.disconnect();
  });

  it('fails safely when AI provider times out or returns errors', async () => {
    // Missing API key -> 503 AI_UNAVAILABLE
    await assert.rejects(
      () => generateWithGemini({ userPrompt: 'test' }, { apiKey: '' }),
      (err) => err instanceof AppError && err.statusCode === 503 && err.code === 'AI_UNAVAILABLE'
    );

    // Timeout -> 504 AI_TIMEOUT
    await assert.rejects(
      () =>
        generateWithGemini(
          { userPrompt: 'test' },
          {
            apiKey: 'fake-test-key',
            timeoutMs: 25,
            fetchImpl: (_url, opts) =>
              new Promise((_resolve, reject) => {
                opts.signal.addEventListener('abort', () => {
                  const abortErr = new Error('Aborted');
                  abortErr.name = 'AbortError';
                  reject(abortErr);
                });
              }),
          }
        ),
      (err) => err instanceof AppError && err.statusCode === 504 && err.code === 'AI_TIMEOUT'
    );

    // Moderation decision parsing via mocked Gemini response
    const modResult = await moderateChatMessage('Great shot!', {
      apiKey: 'fake-test-key',
      fetchImpl: async () => ({
        ok: true,
        json: async () => ({
          candidates: [{ content: { parts: [{ text: '{"allowed":true,"reason":"Clean banter"}' }] } }],
        }),
      }),
    });
    assert.deepEqual(modResult, { allowed: true, reason: 'Clean banter' });
  });

  it('enforces 5 messages per 10 seconds rate limit per user', async () => {
    setChatModeratorOverride(async () => ({ allowed: true, reason: 'OK' }));

    const statuses = [];
    for (let i = 0; i < 6; i++) {
      const res = await fetch(`${baseUrl}/api/matches/${MATCH_ID}/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${otherToken}` },
        body: JSON.stringify({ text: `Cheer ${i + 1}!` }),
      });
      statuses.push(res.status);
    }

    assert.deepEqual(statuses.slice(0, 5), [201, 201, 201, 201, 201]);
    assert.equal(statuses[5], 429);
  });

  it('generates ball commentary asynchronously and prevents duplicates for the same delivery', async () => {
    const emitted = [];
    const commentedKeys = new Set();

    const first = await processBallCommentary(sampleBall, {
      commentedKeys,
      commentaryFn: async (ball, sb) => `${ball.batsman} hits ${ball.runsBat} off ${ball.bowler}! (${sb.score}/${sb.wickets})`,
      onCommentary: (payload) => emitted.push(payload),
    });

    const duplicate = await processBallCommentary(sampleBall, {
      commentedKeys,
      commentaryFn: async () => 'Should not run twice',
      onCommentary: (payload) => emitted.push(payload),
    });

    assert.ok(first);
    assert.equal(duplicate, null);
    assert.equal(emitted.length, 1);
    assert.match(emitted[0].commentary, /V\. Kohli hits 4/);
  });

  it('grounds Ask the Match in persisted PostgreSQL facts and validates inputs', async () => {
    const unauth = await fetch(`${baseUrl}/api/matches/${MATCH_ID}/ask`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question: 'What is the score?' }),
    });
    assert.equal(unauth.status, 401);

    const tooShort = await fetch(`${baseUrl}/api/matches/${MATCH_ID}/ask`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fanToken}` },
      body: JSON.stringify({ question: 'hi' }),
    });
    assert.equal(tooShort.status, 400);

    let capturedContext;
    setAskAnswerOverride(async (_q, ctx) => {
      capturedContext = ctx;
      return `Score is ${ctx.scoreboard.score}/${ctx.scoreboard.wickets} in ${ctx.scoreboard.overs} overs.`;
    });

    const res = await fetch(`${baseUrl}/api/matches/${MATCH_ID}/ask`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${fanToken}` },
      body: JSON.stringify({ question: 'What is the current score?' }),
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.answer, 'Score is 4/0 in 0.1 overs.');
    assert.equal(capturedContext.match.teamA, 'India');
    assert.equal(capturedContext.totalDeliveriesRecorded, 1);

    // Innings summary returns 404 when no deliveries exist yet
    await assert.rejects(
      () => getMatchInningsSummary(EMPTY_MATCH_ID, 1, { summarizeFn: async () => 'x' }),
      (err) => err instanceof AppError && err.statusCode === 404 && err.code === 'INNINGS_DATA_UNAVAILABLE'
    );
  });
});
