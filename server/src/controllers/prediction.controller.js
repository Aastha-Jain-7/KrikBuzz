import { env } from '../config/env.js';
import {
  getMatchLeaderboard,
  getUserPredictionsForMatch,
  submitPrediction,
} from '../services/prediction.service.js';
import { validateMatchId } from '../validators/match.validator.js';
import { validatePredictionInput } from '../validators/prediction.validator.js';

let predictionEventEmitter = null;

/**
 * Registers an optional post-commit emitter for `prediction:submitted` events.
 * Keeps controllers decoupled from Socket.IO.
 */
export const setPredictionEventEmitter = (emitterFn) => {
  predictionEventEmitter = typeof emitterFn === 'function' ? emitterFn : null;
};

export const createPrediction = async (req, res) => {
  const matchId = validateMatchId(req.params.id);
  const { innings, over, bucket } = validatePredictionInput(req.body, {
    maxOvers: env.matchMaxOvers,
  });

  const prediction = await submitPrediction({
    matchId,
    userId: req.user.id,
    innings,
    over,
    bucket,
    maxOvers: env.matchMaxOvers,
  });

  if (predictionEventEmitter) {
    queueMicrotask(() => {
      try {
        predictionEventEmitter({
          matchId,
          predictionId: prediction.id,
          innings: prediction.innings,
          over: prediction.over,
          bucket: prediction.bucket,
          createdAt: prediction.createdAt,
        });
      } catch (err) {
        console.error('[PREDICTIONS] Failed to emit prediction:submitted:', err?.message || err);
      }
    });
  }

  return res.status(201).json({ prediction });
};

export const getLeaderboard = async (req, res) => {
  const matchId = validateMatchId(req.params.id);
  const leaderboard = await getMatchLeaderboard(matchId);
  return res.status(200).json({ matchId, leaderboard });
};

export const getMyPredictions = async (req, res) => {
  const matchId = validateMatchId(req.params.id);
  const predictions = await getUserPredictionsForMatch(matchId, req.user.id);
  return res.status(200).json({ matchId, predictions });
};
