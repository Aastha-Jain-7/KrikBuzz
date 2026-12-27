import { ExtrasType, WicketType } from '../generated/prisma/enums.ts';
import { AppError } from '../utils/AppError.js';

export const BALLS_PER_OVER = 6;
export const MAX_WICKETS = 10;
export const DEFAULT_MAX_OVERS = 20;

const ILLEGAL_EXTRAS_TYPES = new Set([
  ExtrasType.WIDE,
  ExtrasType.NO_BALL,
  ExtrasType.PENALTY,
]);

const VALID_EXTRAS_TYPES = new Set(Object.values(ExtrasType));
const VALID_WICKET_TYPES = new Set(Object.values(WicketType));

/**
 * Returns true if the delivery counts toward the 6 legal balls in an over.
 * Wides, no-balls, and penalty extras do not advance the legal ball count.
 */
export const isLegalDelivery = (extrasType = ExtrasType.NONE) =>
  !ILLEGAL_EXTRAS_TYPES.has(extrasType);

/**
 * Converts a count of legal deliveries into cricket over notation (e.g., 26 -> "4.2").
 * Note: "4.2" means 4 completed overs and 2 legal balls, NOT decimal 4.2.
 */
export const formatOvers = (legalBalls) => {
  if (!Number.isInteger(legalBalls) || legalBalls < 0) {
    throw new AppError('legalBalls must be a non-negative integer', 400, 'INVALID_SCORE_INPUT');
  }
  const completedOvers = Math.floor(legalBalls / BALLS_PER_OVER);
  const ballsInCurrentOver = legalBalls % BALLS_PER_OVER;
  return `${completedOvers}.${ballsInCurrentOver}`;
};

/**
 * Calculates cricket run rate: total runs divided by legal overs (legalBalls / 6).
 * Returns 0 when no legal balls have been bowled yet.
 */
export const calculateRunRate = (totalRuns, legalBalls) => {
  if (!Number.isFinite(totalRuns) || totalRuns < 0 || !Number.isInteger(legalBalls) || legalBalls < 0) {
    throw new AppError('Invalid run-rate calculation input', 400, 'INVALID_SCORE_INPUT');
  }
  if (legalBalls === 0) {
    return 0;
  }
  const oversDecimal = legalBalls / BALLS_PER_OVER;
  return Number((totalRuns / oversDecimal).toFixed(2));
};

/**
 * Determines the 1-based cricket over and ball number for the next delivery.
 * Example: after 6 legal balls, next delivery is over 2, ball 1.
 * Illegal deliveries stay at the current over/ball slot until a legal ball is bowled.
 */
export const computeNextDeliveryPosition = (legalBallsInInnings) => ({
  over: Math.floor(legalBallsInInnings / BALLS_PER_OVER) + 1,
  ball: (legalBallsInInnings % BALLS_PER_OVER) + 1,
});

/**
 * Validates and normalizes a raw ball payload into persisted column values.
 * Enforces `totalRuns = runsBat + extras` and derives `isLegal` from `extrasType`.
 */
export const normalizeBallInput = (input) => {
  if (!input || typeof input !== 'object') {
    throw new AppError('Ball payload must be an object', 400, 'INVALID_BALL');
  }

  const batsman = typeof input.batsman === 'string' ? input.batsman.trim() : '';
  const bowler = typeof input.bowler === 'string' ? input.bowler.trim() : '';
  const runsBat = input.runsBat ?? 0;
  const extras = input.extras ?? 0;
  const extrasType = input.extrasType ?? ExtrasType.NONE;
  const isWicket = Boolean(input.isWicket);
  const wicketType = isWicket ? (input.wicketType ?? null) : null;
  const playerOut = isWicket ? (typeof input.playerOut === 'string' && input.playerOut.trim() ? input.playerOut.trim() : batsman) : null;

  if (!batsman || !bowler) {
    throw new AppError('Batsman and bowler names are required', 400, 'INVALID_BALL');
  }
  if (!Number.isInteger(runsBat) || runsBat < 0 || runsBat > 6) {
    throw new AppError('runsBat must be an integer between 0 and 6', 400, 'INVALID_BALL');
  }
  if (!Number.isInteger(extras) || extras < 0) {
    throw new AppError('extras must be a non-negative integer', 400, 'INVALID_BALL');
  }
  if (!VALID_EXTRAS_TYPES.has(extrasType)) {
    throw new AppError(`Invalid extrasType: ${extrasType}`, 400, 'INVALID_BALL');
  }
  if (extrasType === ExtrasType.WIDE && runsBat !== 0) {
    throw new AppError('runsBat must be 0 on a WIDE delivery; count extra runs in extras', 400, 'INVALID_BALL');
  }
  if (extrasType === ExtrasType.NONE && extras !== 0) {
    throw new AppError('extras must be 0 when extrasType is NONE', 400, 'INVALID_BALL');
  }
  if (extrasType !== ExtrasType.NONE && extras === 0) {
    throw new AppError(`extras must be greater than 0 when extrasType is ${extrasType}`, 400, 'INVALID_BALL');
  }
  if (isWicket && (!wicketType || !VALID_WICKET_TYPES.has(wicketType))) {
    throw new AppError('A valid wicketType is required when isWicket is true', 400, 'INVALID_BALL');
  }

  return {
    batsman,
    bowler,
    runsBat,
    extras,
    extrasType,
    totalRuns: runsBat + extras,
    isWicket,
    wicketType,
    playerOut,
    isLegal: isLegalDelivery(extrasType),
  };
};

/**
 * Pure aggregation of persisted balls for a single innings.
 */
export const calculateInningsSummary = (balls, { maxOvers = DEFAULT_MAX_OVERS } = {}) => {
  const ordered = [...balls].sort((a, b) => a.seq - b.seq);

  let runs = 0;
  let wickets = 0;
  let legalBalls = 0;
  let extras = 0;
  let lastSeq = 0;
  let lastBallOver = 0;

  for (const ball of ordered) {
    runs += ball.totalRuns;
    extras += ball.extras;
    if (ball.isWicket) {
      wickets += 1;
    }
    if (ball.isLegal) {
      legalBalls += 1;
    }
    if (ball.seq > lastSeq) {
      lastSeq = ball.seq;
    }
    if (Number.isInteger(ball.over) && ball.over > lastBallOver) {
      lastBallOver = ball.over;
    }
  }

  const overs = formatOvers(legalBalls);
  const runRate = calculateRunRate(runs, legalBalls);
  const isComplete = wickets >= MAX_WICKETS || legalBalls >= maxOvers * BALLS_PER_OVER;

  return {
    runs,
    wickets,
    extras,
    legalBalls,
    totalBalls: ordered.length,
    overs,
    runRate,
    lastSeq,
    lastBallOver,
    isComplete,
  };
};

/**
 * Formats the final match result once status is COMPLETED.
 */
const formatMatchResult = (match, innings1, innings2) => {
  if (match.status !== 'COMPLETED') {
    return null;
  }
  if (innings2.runs > innings1.runs) {
    const wicketsRemaining = Math.max(0, MAX_WICKETS - innings2.wickets);
    return `${match.teamB} won by ${wicketsRemaining} wicket${wicketsRemaining === 1 ? '' : 's'}`;
  }
  if (innings1.runs > innings2.runs) {
    const margin = innings1.runs - innings2.runs;
    return `${match.teamA} won by ${margin} run${margin === 1 ? '' : 's'}`;
  }
  return 'Match tied';
};

/**
 * Builds the API scoreboard payload for a Match from its persisted Ball records.
 * Derived totals (score, wickets, overs, runRate) always match persisted balls.
 */
export const calculateMatchScoreboard = (match, balls, { maxOvers = DEFAULT_MAX_OVERS } = {}) => {
  const innings1Balls = [];
  const innings2Balls = [];
  let lastSeq = 0;

  for (const ball of balls) {
    if (ball.seq > lastSeq) {
      lastSeq = ball.seq;
    }
    if (ball.innings === 1) {
      innings1Balls.push(ball);
    } else if (ball.innings === 2) {
      innings2Balls.push(ball);
    }
  }

  const innings1 = calculateInningsSummary(innings1Balls, { maxOvers });
  const innings2 = calculateInningsSummary(innings2Balls, { maxOvers });
  const active = match.currentInnings === 2 ? innings2 : innings1;
  const target = match.currentInnings === 2 || innings2Balls.length > 0 ? innings1.runs + 1 : null;

  // Next unstarted over in the active innings (even an illegal ball like a wide locks its over)
  const completedOvers = Math.floor(active.legalBalls / BALLS_PER_OVER);
  const highestStartedOver = Math.max(completedOvers, active.lastBallOver);
  const candidateNextOver = highestStartedOver + 1;
  const nextOpenOver =
    match.status === 'COMPLETED' || candidateNextOver > maxOvers ? null : candidateNextOver;

  return {
    id: match.id,
    name: match.name,
    teamA: match.teamA,
    teamB: match.teamB,
    status: match.status,
    currentInnings: match.currentInnings,
    score: active.runs,
    wickets: active.wickets,
    overs: active.overs,
    runRate: active.runRate,
    legalBalls: active.legalBalls,
    extras: active.extras,
    target,
    maxOvers,
    nextOpenOver,
    result: formatMatchResult(match, innings1, innings2),
    lastSeq,
    innings1,
    innings2,
    createdAt: match.createdAt,
    updatedAt: match.updatedAt,
  };
};
