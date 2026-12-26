import { env } from '../config/env.js';
import { prisma } from '../config/prisma.js';
import { MatchStatus, PredictionBucket } from '../generated/prisma/enums.ts';
import { AppError } from '../utils/AppError.js';
import {
  ORDERED_BUCKETS,
  formatPredictionBucket,
} from '../validators/prediction.validator.js';
import {
  BALLS_PER_OVER,
  DEFAULT_MAX_OVERS,
  calculateInningsSummary,
} from './scoring.service.js';

export const POINTS_EXACT = 10;
export const POINTS_ADJACENT = 3;
export const POINTS_OTHER = 0;

/**
 * Classifies total runs scored in an over (including extras) into a PredictionBucket enum.
 */
export const classifyOverRuns = (totalRuns) => {
  if (!Number.isInteger(totalRuns) || totalRuns < 0) {
    throw new AppError('totalRuns must be a non-negative integer', 400, 'INVALID_SCORE_INPUT');
  }
  if (totalRuns <= 5) {
    return PredictionBucket.RUNS_0_5;
  }
  if (totalRuns <= 10) {
    return PredictionBucket.RUNS_6_10;
  }
  return PredictionBucket.RUNS_11_PLUS;
};

/**
 * Pure scoring rule:
 *   - 10 points for exact bucket match
 *   - 3 points for adjacent bucket match
 *   - 0 points otherwise
 */
export const calculatePredictionPoints = (predictedBucket, actualBucket) => {
  const predictedIdx = ORDERED_BUCKETS.indexOf(predictedBucket);
  const actualIdx = ORDERED_BUCKETS.indexOf(actualBucket);

  if (predictedIdx === -1 || actualIdx === -1) {
    throw new AppError('Invalid prediction bucket for scoring', 400, 'INVALID_BUCKET');
  }

  const distance = Math.abs(predictedIdx - actualIdx);
  if (distance === 0) return POINTS_EXACT;
  if (distance === 1) return POINTS_ADJACENT;
  return POINTS_OTHER;
};

const formatPredictionRecord = (record) => ({
  id: record.id,
  matchId: record.matchId,
  userId: record.userId,
  innings: record.innings,
  over: record.over,
  bucket: formatPredictionBucket(record.bucket),
  actualRuns: record.actualRuns,
  pointsAwarded: record.pointsAwarded,
  createdAt: record.createdAt,
});

/**
 * Submits a prediction for a future (unstarted) over.
 *
 * Uses `SELECT ... FOR UPDATE` on the parent `matches` row — the exact same lock
 * acquired by `recordBall` — so prediction locking at the start of an over is
 * strictly serialized against the first delivery (including wides/no-balls).
 */
export const submitPrediction = async ({
  matchId,
  userId,
  innings,
  over,
  bucket,
  maxOvers = env.matchMaxOvers,
}) => {
  if (over < 1 || over > maxOvers) {
    throw new AppError(`over must be an integer between 1 and ${maxOvers}`, 400, 'VALIDATION_ERROR');
  }

  try {
    const created = await prisma.$transaction(async (tx) => {
      const lockedRows = await tx.$queryRaw`
        SELECT id, status, current_innings AS "currentInnings"
        FROM matches
        WHERE id = ${matchId}
        FOR UPDATE
      `;

      const match = lockedRows[0];
      if (!match) {
        throw new AppError(`Match not found: ${matchId}`, 404, 'MATCH_NOT_FOUND');
      }

      if (match.status === MatchStatus.COMPLETED) {
        throw new AppError(
          `Match ${matchId} is already completed. Predictions are closed.`,
          409,
          'MATCH_COMPLETED'
        );
      }

      if (innings < match.currentInnings) {
        throw new AppError(
          `Innings ${innings} has already completed. Predictions are locked.`,
          409,
          'OVER_LOCKED'
        );
      }

      // If predicting the active innings, check persisted ball state for the over boundary
      if (innings === match.currentInnings) {
        const ballsInOver = await tx.ball.count({
          where: { matchId, innings, over },
        });

        if (ballsInOver > 0) {
          throw new AppError(
            `Predictions for innings ${innings}, over ${over} are locked because the over has already started.`,
            409,
            'OVER_LOCKED'
          );
        }

        const legalBallsInInnings = await tx.ball.count({
          where: { matchId, innings, isLegal: true },
        });

        if (legalBallsInInnings > (over - 1) * BALLS_PER_OVER) {
          throw new AppError(
            `Predictions for innings ${innings}, over ${over} are locked because the over has already started.`,
            409,
            'OVER_LOCKED'
          );
        }
      }

      return tx.prediction.create({
        data: {
          matchId,
          userId,
          innings,
          over,
          bucket,
        },
      });
    });

    return formatPredictionRecord(created);
  } catch (err) {
    if (err?.code === 'P2002') {
      throw new AppError(
        `You have already submitted a prediction for innings ${innings}, over ${over}.`,
        409,
        'PREDICTION_ALREADY_EXISTS'
      );
    }
    throw err;
  }
};

/**
 * Evaluates whether a predicted over is complete based on persisted balls and match state.
 * Never scores an incomplete over prematurely.
 */
export const evaluateOverCompletion = async (
  txOrPrisma,
  matchId,
  innings,
  over,
  { maxOvers = DEFAULT_MAX_OVERS } = {}
) => {
  const match = await txOrPrisma.match.findUnique({
    where: { id: matchId },
    select: { id: true, status: true, currentInnings: true },
  });

  if (!match) {
    return { complete: false, reason: 'MATCH_NOT_FOUND' };
  }

  const inningsBalls = await txOrPrisma.ball.findMany({
    where: { matchId, innings },
    orderBy: { seq: 'asc' },
    select: {
      seq: true,
      over: true,
      totalRuns: true,
      extras: true,
      isWicket: true,
      isLegal: true,
    },
  });

  const overBalls = inningsBalls.filter((b) => b.over === over);
  if (overBalls.length === 0) {
    return { complete: false, reason: 'OVER_NOT_STARTED', actualRuns: 0 };
  }

  const legalBallsInOver = overBalls.filter((b) => b.isLegal).length;
  const actualRuns = overBalls.reduce((sum, b) => sum + b.totalRuns, 0);
  const inningsSummary = calculateInningsSummary(inningsBalls, { maxOvers });

  const inningsEndedOnThisOver =
    (match.currentInnings > innings ||
      match.status === MatchStatus.COMPLETED ||
      inningsSummary.isComplete) &&
    inningsBalls[inningsBalls.length - 1]?.over === over;

  const complete = legalBallsInOver >= BALLS_PER_OVER || inningsEndedOnThisOver;

  return {
    complete,
    reason: complete ? 'OVER_COMPLETE' : 'OVER_IN_PROGRESS',
    actualRuns,
    legalBallsInOver,
    totalDeliveriesInOver: overBalls.length,
    actualBucket: complete ? classifyOverRuns(actualRuns) : null,
  };
};

/**
 * Idempotently scores all unscored predictions for a completed (matchId, innings, over).
 *
 * Uses conditional `updateMany` inside a transaction (`pointsAwarded: null`) so
 * concurrent or duplicate invocations can never double-score or produce duplicate events.
 */
export const finalizeOverPredictions = async (
  matchId,
  innings,
  over,
  { maxOvers = env.matchMaxOvers } = {}
) =>
  prisma.$transaction(async (tx) => {
    // Serialize against any concurrent ball writes / finalization calls
    const lockedRows = await tx.$queryRaw`
      SELECT id FROM matches WHERE id = ${matchId} FOR UPDATE
    `;
    if (lockedRows.length === 0) {
      return { finalized: false, reason: 'MATCH_NOT_FOUND', scoredCount: 0, results: [] };
    }

    const evaluation = await evaluateOverCompletion(tx, matchId, innings, over, { maxOvers });
    if (!evaluation.complete) {
      return {
        finalized: false,
        reason: evaluation.reason,
        scoredCount: 0,
        results: [],
      };
    }

    const actualRuns = evaluation.actualRuns;
    const actualBucket = evaluation.actualBucket;

    const unscored = await tx.prediction.findMany({
      where: {
        matchId,
        innings,
        over,
        pointsAwarded: null,
      },
      select: {
        id: true,
        userId: true,
        bucket: true,
      },
    });

    if (unscored.length === 0) {
      return {
        finalized: false,
        alreadyScored: true,
        reason: 'NO_UNSCORED_PREDICTIONS',
        actualRuns,
        actualBucket: formatPredictionBucket(actualBucket),
        scoredCount: 0,
        results: [],
      };
    }

    const results = [];
    for (const pred of unscored) {
      const points = calculatePredictionPoints(pred.bucket, actualBucket);
      const updated = await tx.prediction.updateMany({
        where: {
          id: pred.id,
          pointsAwarded: null,
        },
        data: {
          actualRuns,
          pointsAwarded: points,
        },
      });

      if (updated.count === 1) {
        results.push({
          predictionId: pred.id,
          userId: pred.userId,
          bucket: formatPredictionBucket(pred.bucket),
          pointsAwarded: points,
        });
      }
    }

    return {
      finalized: results.length > 0,
      alreadyScored: results.length === 0,
      reason: results.length > 0 ? 'FINALIZED' : 'ALREADY_SCORED',
      actualRuns,
      actualBucket: formatPredictionBucket(actualBucket),
      scoredCount: results.length,
      results,
    };
  });

/**
 * Returns the persisted leaderboard for a match with standard competition ranking (1, 1, 3)
 * for tied total points. Never exposes emails, password hashes, or private user fields.
 */
export const getMatchLeaderboard = async (matchId) => {
  const matchExists = await prisma.match.findUnique({
    where: { id: matchId },
    select: { id: true },
  });

  if (!matchExists) {
    throw new AppError(`Match not found: ${matchId}`, 404, 'MATCH_NOT_FOUND');
  }

  const rows = await prisma.$queryRaw`
    SELECT
      u.id AS "userId",
      u.name AS "name",
      COALESCE(SUM(p.points_awarded), 0)::int AS "totalPoints",
      COUNT(*) FILTER (WHERE p.points_awarded = ${POINTS_EXACT})::int AS "correctPredictions",
      COUNT(p.id)::int AS "totalPredictions"
    FROM predictions p
    INNER JOIN users u ON u.id = p.user_id
    WHERE p.match_id = ${matchId}
    GROUP BY u.id, u.name
    ORDER BY "totalPoints" DESC, "correctPredictions" DESC, "totalPredictions" DESC, u.name ASC
  `;

  let previousPoints = null;
  let currentRank = 0;

  return rows.map((row, index) => {
    if (previousPoints === null || row.totalPoints !== previousPoints) {
      currentRank = index + 1;
      previousPoints = row.totalPoints;
    }

    return {
      rank: currentRank,
      userId: row.userId,
      name: row.name,
      totalPoints: row.totalPoints,
      correctPredictions: row.correctPredictions,
      totalPredictions: row.totalPredictions,
    };
  });
};

export const getUserPredictionsForMatch = async (matchId, userId) => {
  const matchExists = await prisma.match.findUnique({
    where: { id: matchId },
    select: { id: true },
  });

  if (!matchExists) {
    throw new AppError(`Match not found: ${matchId}`, 404, 'MATCH_NOT_FOUND');
  }

  const rows = await prisma.prediction.findMany({
    where: { matchId, userId },
    orderBy: [{ innings: 'asc' }, { over: 'asc' }],
  });

  return rows.map(formatPredictionRecord);
};

/**
 * Inspects a post-commit ball event to emit lock notifications and finalize
 * predictions when an over completes. Safe to call asynchronously without blocking
 * ball persistence or the simulator.
 */
export const processPostCommitBallForPredictions = async (
  event,
  {
    maxOvers = env.matchMaxOvers,
    onPredictionsLocked,
    onPredictionsFinalized,
    onLeaderboardUpdated,
    lockedOversCache,
    logger = console,
  } = {}
) => {
  const matchId = event?.match?.id || event?.ball?.matchId;
  const innings = event?.ball?.innings;
  const over = event?.ball?.over;

  if (!matchId || !Number.isInteger(innings) || !Number.isInteger(over)) {
    return;
  }

  const lockKey = `${matchId}:${innings}:${over}`;
  if (!lockedOversCache || !lockedOversCache.has(lockKey)) {
    try {
      const deliveriesInOver = await prisma.ball.count({
        where: { matchId, innings, over },
      });

      if (deliveriesInOver === 1) {
        lockedOversCache?.add(lockKey);
        if (typeof onPredictionsLocked === 'function') {
          onPredictionsLocked({
            matchId,
            innings,
            over,
            lockedAt: event.ball.createdAt
              ? new Date(event.ball.createdAt).toISOString()
              : new Date().toISOString(),
          });
        }
      } else if (deliveriesInOver > 1) {
        lockedOversCache?.add(lockKey);
      }
    } catch (err) {
      logger.error?.(
        `[PREDICTIONS] Failed to check over lock state for ${lockKey}:`,
        err?.message || err
      );
    }
  }

  try {
    const finalization = await finalizeOverPredictions(matchId, innings, over, { maxOvers });
    if (finalization.finalized && finalization.scoredCount > 0) {
      if (typeof onPredictionsFinalized === 'function') {
        onPredictionsFinalized({
          matchId,
          innings,
          over,
          actualRuns: finalization.actualRuns,
          actualBucket: finalization.actualBucket,
          scoredCount: finalization.scoredCount,
          results: finalization.results,
        });
      }

      if (typeof onLeaderboardUpdated === 'function') {
        const leaderboard = await getMatchLeaderboard(matchId);
        onLeaderboardUpdated({ matchId, leaderboard });
      }
    }
  } catch (err) {
    logger.error?.(
      `[PREDICTIONS] Failed to finalize predictions for ${lockKey}:`,
      err?.message || err
    );
  }
};
