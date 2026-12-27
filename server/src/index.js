import http from 'node:http';
import app from './app.js';
import { env } from './config/env.js';
import { connectDatabase, disconnectDatabase } from './config/prisma.js';
import { setChatEventEmitter } from './controllers/chat.controller.js';
import { setPredictionEventEmitter } from './controllers/prediction.controller.js';
import { processBallCommentary } from './services/matchAssistant.service.js';
import { processPostCommitBallForPredictions } from './services/prediction.service.js';
import {
  ensureDemoAndStartSimulator,
  setBallPublisher,
  setMatchResetPublisher,
  stopAllSimulators,
} from './simulator/ballSimulator.js';
import { attachRawWebSocketServer } from './sockets/rawWsServer.js';
import { attachSocketServer } from './sockets/socketServer.js';

const SHUTDOWN_TIMEOUT_MS = 10000;
const MAX_CACHE_ENTRIES = 2000;

const createBoundedSet = (maxSize = MAX_CACHE_ENTRIES) => {
  const set = new Set();
  const originalAdd = set.add.bind(set);
  set.add = (value) => {
    if (!set.has(value) && set.size >= maxSize) {
      const oldest = set.values().next().value;
      set.delete(oldest);
    }
    return originalAdd(value);
  };
  return set;
};

const lockedOversCache = createBoundedSet();
const commentedBallKeys = createBoundedSet();

let server = null;
let socketServer = null;
let rawWsServer = null;
let isShuttingDown = false;

const sanitizeStartupError = (err) => {
  const raw = err?.message || 'Unknown startup error';
  return raw.replace(/postgres(?:ql)?:\/\/\S+/gi, '[REDACTED_DATABASE_URL]');
};

const shutdown = async (signal, exitCode = 0) => {
  if (isShuttingDown) {
    return;
  }
  isShuttingDown = true;

  console.log(`[SERVER] Received ${signal}. Starting graceful shutdown...`);

  const forceExitTimer = setTimeout(() => {
    console.error('[SERVER] Graceful shutdown timed out. Forcing exit.');
    process.exit(1);
  }, SHUTDOWN_TIMEOUT_MS);
  forceExitTimer.unref();

  try {
    setBallPublisher(null);
    setMatchResetPublisher(null);
    setPredictionEventEmitter(null);
    setChatEventEmitter(null);
    await stopAllSimulators();
    console.log('[SIMULATOR] All active simulators stopped.');

    if (rawWsServer) {
      await rawWsServer.close();
      rawWsServer = null;
      console.log('[WS] Raw WebSocket /ws server closed.');
    }

    if (socketServer) {
      await socketServer.close();
      socketServer = null;
      console.log('[SOCKET] Socket.IO server closed.');
    }

    if (server) {
      await new Promise((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      });
      console.log('[SERVER] HTTP server closed.');
    }

    await disconnectDatabase();
    console.log('[DB] PostgreSQL pool and Prisma Client disconnected.');
    clearTimeout(forceExitTimer);
    process.exit(exitCode);
  } catch (err) {
    console.error('[SERVER] Error during shutdown:', sanitizeStartupError(err));
    clearTimeout(forceExitTimer);
    process.exit(1);
  }
};

const startServer = async () => {
  try {
    await connectDatabase();
    console.log('[DB] Connected to PostgreSQL via Prisma 7.');
  } catch (err) {
    console.error(
      '[DB] Failed to connect to PostgreSQL on startup:',
      err?.code || 'DB_CONNECTION_ERROR',
      '-',
      sanitizeStartupError(err)
    );
    await disconnectDatabase().catch(() => {});
    process.exit(1);
  }

  server = http.createServer(app);
  socketServer = attachSocketServer(server, { allowedOrigins: env.clientUrls });
  rawWsServer = attachRawWebSocketServer(server, {
    streamManager: socketServer.streamManager,
    path: '/ws',
  });
  setPredictionEventEmitter(socketServer.emitPredictionSubmitted);
  setChatEventEmitter(socketServer.emitChatMessage);
  setMatchResetPublisher((resetResult) => {
    const matchId = resetResult?.match?.id;
    if (matchId) {
      const prefix = `${matchId}:`;
      for (const key of [...lockedOversCache]) {
        if (key.startsWith(prefix)) lockedOversCache.delete(key);
      }
      for (const key of [...commentedBallKeys]) {
        if (key.startsWith(prefix)) commentedBallKeys.delete(key);
      }
      socketServer.emitMatchReset(resetResult);
    }
  });
  setBallPublisher((event) => {
    // 1. Immediately schedule ordered ball broadcast (never blocks simulator)
    socketServer.publishBall(event);
    // 2. Asynchronously handle over-lock, prediction finalization, and leaderboard updates
    queueMicrotask(() => {
      processPostCommitBallForPredictions(event, {
        maxOvers: env.matchMaxOvers,
        lockedOversCache,
        onPredictionsLocked: socketServer.emitPredictionsLocked,
        onPredictionsFinalized: socketServer.emitPredictionsFinalized,
        onLeaderboardUpdated: socketServer.emitLeaderboardUpdated,
      }).catch((err) => {
        console.error('[PREDICTIONS] Post-commit processing error:', err?.message || err);
      });
    });
    // 3. Asynchronously generate one short AI commentary line if Gemini is configured
    if (env.geminiApiKey) {
      queueMicrotask(() => {
        processBallCommentary(event, {
          commentedKeys: commentedBallKeys,
          onCommentary: socketServer.emitBallCommentary,
        }).catch(() => {});
      });
    }
  });

  server.listen(env.port, () => {
    console.log(`[SERVER] KrikBuzz Live API running in ${env.nodeEnv} mode on http://localhost:${env.port}`);
    console.log('[SOCKET] Socket.IO attached to HTTP server.');
    console.log('[WS] Raw WebSocket endpoint ready at /ws?matchId=<id>&since=<seq>');
  });

  server.on('error', (err) => {
    console.error('[SERVER] HTTP server error:', sanitizeStartupError(err));
    shutdown('SERVER_ERROR', 1);
  });

  if (env.simulatorEnabled) {
    try {
      const { match, simulator } = await ensureDemoAndStartSimulator();
      console.log(
        `[SIMULATOR] Demo match "${match.id}" ready (status=${match.status}, started=${simulator.started}, interval=${env.simulatorIntervalMs}ms).`
      );
    } catch (err) {
      console.error('[SIMULATOR] Failed to initialize demo simulator:', sanitizeStartupError(err));
    }
  }
};

process.on('SIGINT', () => shutdown('SIGINT', 0));
process.on('SIGTERM', () => shutdown('SIGTERM', 0));
process.on('unhandledRejection', (reason) => {
  console.error('[SERVER] Unhandled promise rejection:', sanitizeStartupError(reason));
  shutdown('unhandledRejection', 1);
});
process.on('uncaughtException', (err) => {
  console.error('[SERVER] Uncaught exception:', sanitizeStartupError(err));
  shutdown('uncaughtException', 1);
});

startServer();
