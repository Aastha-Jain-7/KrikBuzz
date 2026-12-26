import { env } from '../config/env.js';
import { MatchStatus } from '../generated/prisma/enums.ts';
import {
  DEMO_MATCH_ID,
  ensureDemoMatch,
  getMatchWithScore,
  recordBall,
} from '../services/match.service.js';
import { generateDelivery } from './deliveryGenerator.js';

const activeSimulators = new Map();
let ballPublisher = null;

/**
 * Registers a post-commit publisher callback (used in Phase 5 for Socket.IO broadcasting).
 * Keeps the simulator completely decoupled from WebSocket implementation.
 */
export const setBallPublisher = (publisherFn) => {
  ballPublisher = typeof publisherFn === 'function' ? publisherFn : null;
};

const getOrCreateState = (matchId) => {
  if (!activeSimulators.has(matchId)) {
    activeSimulators.set(matchId, {
      matchId,
      timer: null,
      intervalMs: env.simulatorIntervalMs,
      inFlight: false,
      activePromise: null,
      lastSeq: 0,
      lastBallAt: null,
      rng: Math.random,
    });
  }
  return activeSimulators.get(matchId);
};

export const getSimulatorStatus = (matchId = DEMO_MATCH_ID) => {
  const state = activeSimulators.get(matchId);
  if (!state) {
    return {
      matchId,
      running: false,
      intervalMs: null,
      inFlight: false,
      lastSeq: null,
      lastBallAt: null,
    };
  }

  return {
    matchId: state.matchId,
    running: Boolean(state.timer),
    intervalMs: state.timer ? state.intervalMs : null,
    inFlight: state.inFlight,
    lastSeq: state.lastSeq,
    lastBallAt: state.lastBallAt,
  };
};

/**
 * Generates and persists exactly one ball for `matchId` (prevents overlapping executions).
 */
export const stepSimulator = async (
  matchId,
  { delivery, rng, maxOvers = env.matchMaxOvers } = {}
) => {
  const state = getOrCreateState(matchId);

  if (state.inFlight) {
    return { skipped: true, reason: 'DELIVERY_IN_FLIGHT', status: getSimulatorStatus(matchId) };
  }

  state.inFlight = true;
  const work = (async () => {
    const scoreboard = await getMatchWithScore(matchId, { maxOvers });
    state.lastSeq = scoreboard.lastSeq;

    if (scoreboard.status === MatchStatus.COMPLETED) {
      stopSimulatorLoopOnly(matchId);
      return { skipped: true, reason: 'MATCH_COMPLETED', status: getSimulatorStatus(matchId) };
    }

    const nextDelivery = delivery ?? generateDelivery(scoreboard, { rng: rng ?? state.rng });
    const result = await recordBall(matchId, nextDelivery, {
      maxOvers,
      onBallPersisted: ballPublisher,
    });

    state.lastSeq = result.ball.seq;
    state.lastBallAt = result.ball.createdAt.toISOString();

    if (result.match.status === MatchStatus.COMPLETED) {
      stopSimulatorLoopOnly(matchId);
    }

    return {
      skipped: false,
      ball: result.ball,
      scoreboard: result.scoreboard,
      status: getSimulatorStatus(matchId),
    };
  })();

  state.activePromise = work;

  try {
    return await work;
  } finally {
    state.inFlight = false;
    state.activePromise = null;
  }
};

const stopSimulatorLoopOnly = (matchId) => {
  const state = activeSimulators.get(matchId);
  if (state?.timer) {
    clearInterval(state.timer);
    state.timer = null;
  }
};

/**
 * Starts a single non-overlapping simulation interval for `matchId`.
 * Calling this repeatedly for the same match is a safe no-op.
 */
export const startSimulator = async (
  matchId,
  { intervalMs = env.simulatorIntervalMs, rng = Math.random, maxOvers = env.matchMaxOvers } = {}
) => {
  const existing = activeSimulators.get(matchId);
  if (existing?.timer) {
    return {
      started: false,
      alreadyRunning: true,
      status: getSimulatorStatus(matchId),
    };
  }

  const scoreboard = await getMatchWithScore(matchId, { maxOvers });
  if (scoreboard.status === MatchStatus.COMPLETED) {
    return {
      started: false,
      alreadyRunning: false,
      reason: 'MATCH_COMPLETED',
      status: getSimulatorStatus(matchId),
    };
  }

  const state = getOrCreateState(matchId);
  state.intervalMs = intervalMs;
  state.rng = rng;
  state.lastSeq = scoreboard.lastSeq;

  const tick = async () => {
    try {
      const outcome = await stepSimulator(matchId, { rng: state.rng, maxOvers });
      if (!outcome.skipped) {
        const b = outcome.ball;
        console.log(
          `[SIMULATOR] ${matchId} seq=${b.seq} inn=${b.innings} ${b.over}.${b.ball} ` +
            `bat=${b.runsBat} ext=${b.extras}(${b.extrasType}) wkt=${b.isWicket} ` +
            `score=${outcome.scoreboard.score}/${outcome.scoreboard.wickets} (${outcome.scoreboard.overs})`
        );
      } else if (outcome.reason === 'MATCH_COMPLETED') {
        console.log(`[SIMULATOR] Match ${matchId} completed. Stopping simulation loop.`);
      }
    } catch (err) {
      console.error(`[SIMULATOR] Error generating ball for ${matchId}:`, err?.message || err);
    }
  };

  state.timer = setInterval(tick, intervalMs);
  state.timer.unref?.();

  return {
    started: true,
    alreadyRunning: false,
    status: getSimulatorStatus(matchId),
  };
};

export const stopSimulator = async (matchId) => {
  const state = activeSimulators.get(matchId);
  if (!state) {
    return { stopped: false, status: getSimulatorStatus(matchId) };
  }

  const wasRunning = Boolean(state.timer);
  stopSimulatorLoopOnly(matchId);

  if (state.activePromise) {
    await state.activePromise.catch(() => {});
  }

  return {
    stopped: wasRunning,
    status: getSimulatorStatus(matchId),
  };
};

export const stopAllSimulators = async () => {
  const matchIds = [...activeSimulators.keys()];
  for (const matchId of matchIds) {
    await stopSimulator(matchId);
  }
};

export const ensureDemoAndStartSimulator = async ({
  intervalMs = env.simulatorIntervalMs,
  maxOvers = env.matchMaxOvers,
} = {}) => {
  const demoMatch = await ensureDemoMatch();
  const result = await startSimulator(demoMatch.id, { intervalMs, maxOvers });
  return { match: demoMatch, simulator: result };
};
