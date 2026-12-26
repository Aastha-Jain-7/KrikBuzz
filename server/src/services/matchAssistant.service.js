import { env } from '../config/env.js';
import { prisma } from '../config/prisma.js';
import { AppError } from '../utils/AppError.js';
import {
  answerMatchQuestion,
  generateBallCommentary,
  generateInningsSummary,
} from './ai.service.js';
import { calculateInningsSummary, calculateMatchScoreboard } from './scoring.service.js';

const BALL_CONTEXT_SELECT = Object.freeze({
  seq: true,
  innings: true,
  over: true,
  ball: true,
  batsman: true,
  bowler: true,
  runsBat: true,
  extras: true,
  extrasType: true,
  totalRuns: true,
  isWicket: true,
  wicketType: true,
  playerOut: true,
  isLegal: true,
});

const aggregatePlayerStats = (balls) => {
  const batting = new Map();
  const bowling = new Map();

  for (const b of balls) {
    if (!batting.has(b.batsman)) {
      batting.set(b.batsman, { player: b.batsman, runs: 0, balls: 0, fours: 0, sixes: 0, out: false });
    }
    const bat = batting.get(b.batsman);
    bat.runs += b.runsBat;
    if (b.isLegal) bat.balls += 1;
    if (b.runsBat === 4) bat.fours += 1;
    if (b.runsBat === 6) bat.sixes += 1;
    if (b.isWicket && b.playerOut === b.batsman) bat.out = true;

    if (!bowling.has(b.bowler)) {
      bowling.set(b.bowler, { bowler: b.bowler, runsConceded: 0, legalBalls: 0, wickets: 0 });
    }
    const bowl = bowling.get(b.bowler);
    bowl.runsConceded += b.totalRuns;
    if (b.isLegal) bowl.legalBalls += 1;
    if (b.isWicket) bowl.wickets += 1;
  }

  return {
    batting: [...batting.values()].sort((a, b) => b.runs - a.runs),
    bowling: [...bowling.values()].sort((a, b) => b.wickets - a.wickets || a.runsConceded - b.runsConceded),
  };
};

const buildMatchContext = async (matchId, { maxOvers = env.matchMaxOvers } = {}) => {
  const match = await prisma.match.findUnique({
    where: { id: matchId },
    include: {
      balls: {
        orderBy: { seq: 'asc' },
        select: BALL_CONTEXT_SELECT,
      },
    },
  });

  if (!match) {
    throw new AppError(`Match not found: ${matchId}`, 404, 'MATCH_NOT_FOUND');
  }

  const scoreboard = calculateMatchScoreboard(match, match.balls, { maxOvers });
  const stats = aggregatePlayerStats(match.balls);
  const wickets = match.balls.filter((b) => b.isWicket);
  const recentBalls = match.balls.slice(-18);

  return {
    match: {
      id: match.id,
      name: match.name,
      teamA: match.teamA,
      teamB: match.teamB,
      status: match.status,
      currentInnings: match.currentInnings,
    },
    scoreboard: {
      score: scoreboard.score,
      wickets: scoreboard.wickets,
      overs: scoreboard.overs,
      runRate: scoreboard.runRate,
      extras: scoreboard.extras,
      target: scoreboard.target,
      innings1: scoreboard.innings1,
      innings2: scoreboard.innings2,
    },
    totalDeliveriesRecorded: match.balls.length,
    battingSummary: stats.batting,
    bowlingSummary: stats.bowling,
    fallOfWickets: wickets,
    recentDeliveries: recentBalls,
  };
};

export const askMatchAssistant = async (
  matchId,
  question,
  { answerFn = answerMatchQuestion, maxOvers = env.matchMaxOvers } = {}
) => {
  const context = await buildMatchContext(matchId, { maxOvers });
  const answer = await answerFn(question, context);

  return {
    matchId,
    question,
    answer,
    dataLastSeq: context.totalDeliveriesRecorded,
  };
};

export const getMatchInningsSummary = async (
  matchId,
  innings,
  { summarizeFn = generateInningsSummary, maxOvers = env.matchMaxOvers } = {}
) => {
  const match = await prisma.match.findUnique({
    where: { id: matchId },
    include: {
      balls: {
        where: { innings },
        orderBy: { seq: 'asc' },
        select: BALL_CONTEXT_SELECT,
      },
    },
  });

  if (!match) {
    throw new AppError(`Match not found: ${matchId}`, 404, 'MATCH_NOT_FOUND');
  }

  if (match.balls.length === 0) {
    throw new AppError(
      `No deliveries recorded yet for innings ${innings}`,
      404,
      'INNINGS_DATA_UNAVAILABLE'
    );
  }

  const summary = calculateInningsSummary(match.balls, { maxOvers });
  const stats = aggregatePlayerStats(match.balls);
  const keyEvents = match.balls.filter((b) => b.isWicket || b.runsBat >= 4);

  const highlights = await summarizeFn({
    match: `${match.teamA} vs ${match.teamB}`,
    innings,
    summary,
    battingSummary: stats.batting.slice(0, 5),
    bowlingSummary: stats.bowling.slice(0, 5),
    keyEvents: keyEvents.slice(-12),
  });

  return {
    matchId,
    innings,
    summary,
    highlights,
  };
};

/**
 * Generates and emits a single short AI commentary line for a persisted ball.
 * Deduplicated per (matchId, seq) and never blocks ball delivery or simulator.
 */
export const processBallCommentary = async (
  event,
  {
    commentaryFn = generateBallCommentary,
    onCommentary,
    commentedKeys = new Set(),
    logger = console,
  } = {}
) => {
  const matchId = event?.match?.id || event?.ball?.matchId;
  const seq = event?.ball?.seq;
  if (!matchId || typeof seq !== 'number') {
    return null;
  }

  const key = `${matchId}:${seq}`;
  if (commentedKeys.has(key)) {
    return null;
  }
  commentedKeys.add(key);

  try {
    const commentary = await commentaryFn(event.ball, event.scoreboard);
    const payload = {
      matchId,
      seq,
      innings: event.ball.innings,
      over: event.ball.over,
      ball: event.ball.ball,
      commentary,
      createdAt: new Date().toISOString(),
    };
    if (typeof onCommentary === 'function') {
      onCommentary(payload);
    }
    return payload;
  } catch (err) {
    // Allow retry only if explicitly needed later; do not disrupt live stream
    logger.warn?.(
      `[COMMENTARY] Skipped commentary for ${key}:`,
      err?.message || 'AI unavailable'
    );
    return null;
  }
};
