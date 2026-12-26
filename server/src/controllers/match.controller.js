import { env } from '../config/env.js';
import { getMatchBallsSince, listMatchesWithScores } from '../services/match.service.js';
import {
  getSimulatorStatus,
  startSimulator,
  stepSimulator,
  stopSimulator,
} from '../simulator/ballSimulator.js';
import {
  validateLimitParam,
  validateMatchId,
  validateSimulateBody,
  validateSinceParam,
} from '../validators/match.validator.js';

export const listMatches = async (_req, res) => {
  const matches = await listMatchesWithScores({ maxOvers: env.matchMaxOvers });
  return res.status(200).json({ matches });
};

export const getMatchBalls = async (req, res) => {
  const matchId = validateMatchId(req.params.id);
  const since = validateSinceParam(req.query.since);
  const limit = validateLimitParam(req.query.limit);

  const balls = await getMatchBallsSince(matchId, { since, limit });
  return res.status(200).json({ balls });
};

export const simulateMatch = async (req, res) => {
  const matchId = validateMatchId(req.params.id);
  const { action, intervalMs } = validateSimulateBody(req.body);

  if (action === 'status') {
    return res.status(200).json({
      action: 'status',
      simulator: getSimulatorStatus(matchId),
    });
  }

  if (action === 'stop') {
    const result = await stopSimulator(matchId);
    return res.status(200).json({
      action: 'stop',
      ...result,
    });
  }

  if (action === 'start') {
    const result = await startSimulator(matchId, {
      intervalMs: intervalMs ?? env.simulatorIntervalMs,
      maxOvers: env.matchMaxOvers,
    });
    const statusCode = result.reason === 'MATCH_COMPLETED' ? 409 : 200;
    return res.status(statusCode).json({
      action: 'start',
      ...result,
    });
  }

  const result = await stepSimulator(matchId, { maxOvers: env.matchMaxOvers });
  const statusCode = result.reason === 'MATCH_COMPLETED' || result.reason === 'DELIVERY_IN_FLIGHT' ? 409 : 200;
  return res.status(statusCode).json({
    action: 'step',
    ...result,
  });
};
