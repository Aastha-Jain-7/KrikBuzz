import crypto from 'node:crypto';
import { WebSocket, WebSocketServer } from 'ws';
import { parseMatchSubscriptionInput } from './room.js';

const WS_OPEN = WebSocket.OPEN;

const sendJson = (ws, payload) => {
  if (ws.readyState === WS_OPEN) {
    ws.send(JSON.stringify(payload));
  }
};

/**
 * Adapts a native `ws` WebSocket connection to the subscription interface expected
 * by `createMatchStreamManager`, reusing the exact same race-condition-proof
 * recovery-to-live buffering and deduplication logic as Socket.IO.
 */
const createWsSocketAdapter = (ws, id) => ({
  id,
  get connected() {
    return ws.readyState === WS_OPEN;
  },
  join: () => {},
  leave: () => {},
  emit: (eventName, payload) => {
    if (eventName === 'ball:new' && payload?.ball) {
      sendJson(ws, {
        type: 'ball',
        seq: payload.ball.seq,
        matchId: payload.matchId,
        source: payload.source,
        ball: payload.ball,
        scoreboard: payload.scoreboard ?? null,
      });
      return;
    }

    if (eventName === 'match:sync') {
      sendJson(ws, {
        type: 'sync',
        ...payload,
      });
      return;
    }

    if (eventName === 'match:error') {
      sendJson(ws, {
        type: 'error',
        ...payload,
      });
      return;
    }

    sendJson(ws, { type: eventName, ...payload });
  },
});

/**
 * Attaches a native WebSocket server at `path` (default `/ws`) using `noServer: true`
 * so Socket.IO's `/socket.io/` upgrade listener remains completely untouched.
 *
 * Clients connect via: `ws://<host>/ws?matchId=<id>&since=<seq>`
 */
export const attachRawWebSocketServer = (
  httpServer,
  { streamManager, path = '/ws', logger = console } = {}
) => {
  if (!streamManager) {
    throw new Error('streamManager is required for attachRawWebSocketServer');
  }

  const wss = new WebSocketServer({ noServer: true });

  const handleUpgrade = (req, socket, head) => {
    let parsedUrl;
    try {
      parsedUrl = new URL(req.url || '/', 'http://localhost');
    } catch {
      return;
    }

    if (parsedUrl.pathname !== path) {
      // Leave other upgrade paths (e.g., /socket.io/) untouched
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req, parsedUrl);
    });
  };

  httpServer.on('upgrade', handleUpgrade);

  wss.on('connection', async (ws, _req, parsedUrl) => {
    const adapterId = `ws:${crypto.randomUUID()}`;
    const adapter = createWsSocketAdapter(ws, adapterId);

    const rawMatchId = parsedUrl.searchParams.get('matchId');
    const rawSince = parsedUrl.searchParams.get('since');

    let subscription;
    try {
      subscription = parseMatchSubscriptionInput({
        matchId: rawMatchId ?? '',
        since: rawSince ?? undefined,
      });
    } catch (err) {
      sendJson(ws, {
        type: 'error',
        code: err?.code || 'INVALID_SUBSCRIPTION',
        message: err?.message || 'Invalid matchId or since parameter',
      });
      ws.close(1008, err?.code || 'INVALID_SUBSCRIPTION');
      return;
    }

    ws.on('close', () => {
      streamManager.unsubscribeAll(adapter);
    });

    ws.on('error', (err) => {
      logger.warn?.('[WS] Socket error:', err?.message || err);
      streamManager.unsubscribeAll(adapter);
    });

    const result = await streamManager.subscribeToMatch(adapter, subscription);
    if (!result.ok && ws.readyState === WS_OPEN) {
      ws.close(
        result.reason === 'MATCH_NOT_FOUND' ? 1008 : 1011,
        result.reason || 'RECOVERY_FAILED'
      );
    }
  });

  const close = () =>
    new Promise((resolve) => {
      httpServer.off('upgrade', handleUpgrade);
      for (const client of wss.clients) {
        client.terminate();
      }
      wss.close(() => resolve());
    });

  return { wss, close };
};
