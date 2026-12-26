import app from './app.js';
import { env } from './config/env.js';
import { connectDatabase, disconnectDatabase } from './config/prisma.js';
import { ensureDemoAndStartSimulator, stopAllSimulators } from './simulator/ballSimulator.js';

const SHUTDOWN_TIMEOUT_MS = 10000;

let server = null;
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
    await stopAllSimulators();
    console.log('[SIMULATOR] All active simulators stopped.');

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

  server = app.listen(env.port, () => {
    console.log(`[SERVER] KrikBuzz Live API running in ${env.nodeEnv} mode on http://localhost:${env.port}`);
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
