import { prisma } from '../config/prisma.js';
import { MatchStatus } from '../generated/prisma/enums.ts';
import { AppError } from '../utils/AppError.js';
import {
  DEFAULT_MAX_OVERS,
  calculateInningsSummary,
  calculateMatchScoreboard,
  computeNextDeliveryPosition,
  normalizeBallInput,
} from './scoring.service.js';

export const DEMO_MATCH_ID = 'demo';

const DEFAULT_DEMO_MATCH = Object.freeze({
  id: DEMO_MATCH_ID,
  name: 'India vs Australia — Live Demo',
  teamA: 'India',
  teamB: 'Australia',
  status: MatchStatus.LIVE,
  currentInnings: 1,
});

const BALL_SELECT = Object.freeze({
  id: true,
  matchId: true,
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
  createdAt: true,
});

/**
 * Ensures the persistent demo match with id="demo" exists without creating duplicates.
 * Safe under concurrent startup calls.
 */
export const ensureDemoMatch = async () => {
  const existing = await prisma.match.findUnique({ where: { id: DEMO_MATCH_ID } });
  if (existing) {
    return existing;
  }

  try {
    return await prisma.match.create({
      data: { ...DEFAULT_DEMO_MATCH },
    });
  } catch (err) {
    if (err?.code === 'P2002') {
      return prisma.match.findUnique({ where: { id: DEMO_MATCH_ID } });
    }
    throw err;
  }
};

export const listMatchesWithScores = async ({ maxOvers = DEFAULT_MAX_OVERS } = {}) => {
  const matches = await prisma.match.findMany({
    orderBy: [{ status: 'asc' }, { createdAt: 'asc' }],
    include: {
      balls: {
        orderBy: { seq: 'asc' },
        select: BALL_SELECT,
      },
    },
  });

  return matches.map((match) => calculateMatchScoreboard(match, match.balls, { maxOvers }));
};

export const getMatchWithScore = async (matchId, { maxOvers = DEFAULT_MAX_OVERS } = {}) => {
  const match = await prisma.match.findUnique({
    where: { id: matchId },
    include: {
      balls: {
        orderBy: { seq: 'asc' },
        select: BALL_SELECT,
      },
    },
  });

  if (!match) {
    throw new AppError(`Match not found: ${matchId}`, 404, 'MATCH_NOT_FOUND');
  }

  return calculateMatchScoreboard(match, match.balls, { maxOvers });
};

export const getMatchBallsSince = async (matchId, { since = 0, limit = 200 } = {}) => {
  const matchExists = await prisma.match.findUnique({
    where: { id: matchId },
    select: { id: true },
  });

  if (!matchExists) {
    throw new AppError(`Match not found: ${matchId}`, 404, 'MATCH_NOT_FOUND');
  }

  return prisma.ball.findMany({
    where: {
      matchId,
      seq: { gt: since },
    },
    orderBy: { seq: 'asc' },
    take: limit,
    select: BALL_SELECT,
  });
};

/**
 * Atomically records a single delivery for a match inside a PostgreSQL transaction.
 * Locks the parent `matches` row (`FOR UPDATE`) so concurrent writers strictly serialize
 * sequence numbers, over/ball positions, and innings/status transitions.
 *
 * `onBallPersisted` is invoked ONLY AFTER the transaction commits, keeping real-time
 * event publishing cleanly decoupled from DB writes.
 */
export const recordBall = async (
  matchId,
  rawBallInput,
  { maxOvers = DEFAULT_MAX_OVERS, onBallPersisted } = {}
) => {
  const normalized = normalizeBallInput(rawBallInput);

  const result = await prisma.$transaction(async (tx) => {
    const lockedRows = await tx.$queryRaw`
      SELECT id, name, team_a AS "teamA", team_b AS "teamB", status, current_innings AS "currentInnings",
             created_at AS "createdAt", updated_at AS "updatedAt"
      FROM matches
      WHERE id = ${matchId}
      FOR UPDATE
    `;

    const match = lockedRows[0];
    if (!match) {
      throw new AppError(`Match not found: ${matchId}`, 404, 'MATCH_NOT_FOUND');
    }

    if (match.status === MatchStatus.COMPLETED) {
      throw new AppError(`Match ${matchId} is already completed`, 409, 'MATCH_COMPLETED');
    }

    const existingBalls = await tx.ball.findMany({
      where: { matchId },
      orderBy: { seq: 'asc' },
      select: BALL_SELECT,
    });

    const lastSeq = existingBalls.length > 0 ? existingBalls[existingBalls.length - 1].seq : 0;
    const nextSeq = lastSeq + 1;
    const innings = match.currentInnings;

    const inningsBalls = existingBalls.filter((b) => b.innings === innings);
    const legalBallsBefore = inningsBalls.filter((b) => b.isLegal).length;
    const { over, ball: ballNumber } = computeNextDeliveryPosition(legalBallsBefore);

    const createdBall = await tx.ball.create({
      data: {
        matchId,
        seq: nextSeq,
        innings,
        over,
        ball: ballNumber,
        ...normalized,
      },
      select: BALL_SELECT,
    });

    const updatedInningsBalls = [...inningsBalls, createdBall];
    const inningsSummary = calculateInningsSummary(updatedInningsBalls, { maxOvers });

    const matchUpdate = {};
    if (match.status === MatchStatus.UPCOMING) {
      matchUpdate.status = MatchStatus.LIVE;
    }

    if (innings === 1 && inningsSummary.isComplete) {
      matchUpdate.currentInnings = 2;
    } else if (innings === 2) {
      const innings1Summary = calculateInningsSummary(
        existingBalls.filter((b) => b.innings === 1),
        { maxOvers }
      );
      const target = innings1Summary.runs + 1;
      if (inningsSummary.isComplete || inningsSummary.runs >= target) {
        matchUpdate.status = MatchStatus.COMPLETED;
      }
    }

    const updatedMatch =
      Object.keys(matchUpdate).length > 0
        ? await tx.match.update({
            where: { id: matchId },
            data: matchUpdate,
          })
        : match;

    const allBalls = [...existingBalls, createdBall];
    const scoreboard = calculateMatchScoreboard(updatedMatch, allBalls, { maxOvers });

    return {
      ball: createdBall,
      match: updatedMatch,
      scoreboard,
    };
  });

  if (typeof onBallPersisted === 'function') {
    try {
      await onBallPersisted(result);
    } catch (err) {
      console.error('[MATCH] onBallPersisted hook failed:', err?.message || err);
    }
  }

  return result;
};
