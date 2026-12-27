import { Server } from 'socket.io';
import { env } from '../config/env.js';
import { createMatchStreamManager } from './matchStream.js';
import { extractHandshakeSubscription, getMatchRoom, parseMatchSubscriptionInput } from './room.js';

/**
 * Attaches Socket.IO to the existing HTTP server and returns a controller object
 * exposing the post-commit `publishBall` hook and graceful `close()` method.
 *
 * Future horizontal scaling: pass a Redis adapter (e.g. `@socket.io/redis-adapter`)
 * via `io.adapter(...)` without changing route, simulator, or scoring code.
 */
export const attachSocketServer = (
  httpServer,
  {
    allowedOrigins = env.clientUrls,
    streamManager = createMatchStreamManager(),
    logger = console,
  } = {}
) => {
  const io = new Server(httpServer, {
    cors: {
      origin: (origin, callback) => {
        if (!origin || allowedOrigins.includes(origin)) {
          return callback(null, true);
        }
        return callback(new Error('Origin not allowed by CORS policy'), false);
      },
      credentials: true,
    },
  });

  io.on('connection', (socket) => {
    // Auto-subscribe if the client supplied `matchId` (and optional `since`) in handshake
    let initialSubscription;
    try {
      initialSubscription = extractHandshakeSubscription(socket.handshake);
    } catch (err) {
      socket.emit('match:error', {
        code: err?.code || 'INVALID_SUBSCRIPTION',
        message: err?.message || 'Invalid match subscription parameters',
      });
    }

    if (initialSubscription) {
      streamManager.subscribeToMatch(socket, initialSubscription);
    }

    socket.on('match:join', async (payload, ack) => {
      let parsed;
      try {
        parsed = parseMatchSubscriptionInput(payload);
      } catch (err) {
        const errorBody = {
          code: err?.code || 'INVALID_SUBSCRIPTION',
          message: err?.message || 'Invalid match subscription parameters',
        };
        socket.emit('match:error', errorBody);
        if (typeof ack === 'function') {
          ack({ ok: false, error: errorBody });
        }
        return;
      }

      const result = await streamManager.subscribeToMatch(socket, parsed);
      if (typeof ack === 'function') {
        ack(result);
      }
    });

    socket.on('match:leave', async (payload, ack) => {
      try {
        const { matchId } = parseMatchSubscriptionInput({
          matchId: payload?.matchId,
          since: undefined,
        });
        const left = await streamManager.unsubscribeFromMatch(socket, matchId);
        if (typeof ack === 'function') {
          ack({ ok: true, left });
        }
      } catch (err) {
        const errorBody = {
          code: err?.code || 'INVALID_MATCH_ID',
          message: err?.message || 'Invalid match ID',
        };
        socket.emit('match:error', errorBody);
        if (typeof ack === 'function') {
          ack({ ok: false, error: errorBody });
        }
      }
    });

    socket.on('disconnect', () => {
      streamManager.unsubscribeAll(socket);
    });
  });

  const emitToMatchRoom = (matchId, eventName, payload) => {
    if (!matchId) {
      return;
    }
    try {
      io.to(getMatchRoom(matchId)).emit(eventName, payload);
    } catch (err) {
      logger.error?.(
        `[SOCKET] Failed to emit "${eventName}" to match "${matchId}":`,
        err?.message || err
      );
    }
  };

  const emitPredictionSubmitted = (payload) =>
    emitToMatchRoom(payload?.matchId, 'prediction:submitted', payload);

  const emitPredictionsLocked = (payload) =>
    emitToMatchRoom(payload?.matchId, 'predictions:locked', payload);

  const emitPredictionsFinalized = (payload) =>
    emitToMatchRoom(payload?.matchId, 'predictions:finalized', payload);

  const emitLeaderboardUpdated = (payload) =>
    emitToMatchRoom(payload?.matchId, 'leaderboard:updated', payload);

  const emitChatMessage = (payload) =>
    emitToMatchRoom(payload?.matchId, 'chat:message', payload);

  const emitBallCommentary = (payload) =>
    emitToMatchRoom(payload?.matchId, 'ball:commentary', payload);

  const emitMatchReset = (payload) => {
    const matchId = payload?.match?.id || payload?.matchId;
    if (!matchId) {
      return;
    }
    streamManager.resetMatchSubscribers(matchId, payload.scoreboard ?? null);
  };

  const close = () =>
    new Promise((resolve, reject) => {
      io.close((err) => {
        if (err) {
          logger.error?.('[SOCKET] Error closing Socket.IO server:', err.message);
          reject(err);
          return;
        }
        resolve();
      });
    });

  return {
    io,
    streamManager,
    publishBall: streamManager.publishBall,
    emitPredictionSubmitted,
    emitPredictionsLocked,
    emitPredictionsFinalized,
    emitLeaderboardUpdated,
    emitChatMessage,
    emitBallCommentary,
    emitMatchReset,
    getSubscriberCount: streamManager.getSubscriberCount,
    close,
  };
};
