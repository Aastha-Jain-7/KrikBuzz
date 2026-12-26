import { AppError } from '../utils/AppError.js';

const MATCH_ID_REGEX = /^[a-zA-Z0-9_-]{1,64}$/;
const VALID_SIMULATION_ACTIONS = new Set(['start', 'stop', 'step', 'status']);
const MIN_INTERVAL_MS = 500;
const MAX_INTERVAL_MS = 60000;
const DEFAULT_BALL_LIMIT = 200;
const MAX_BALL_LIMIT = 500;

export const validateMatchId = (rawId) => {
  const id = typeof rawId === 'string' ? rawId.trim() : '';
  if (!id || !MATCH_ID_REGEX.test(id)) {
    throw new AppError(
      'Invalid match ID. Use 1-64 alphanumeric characters, hyphens, or underscores.',
      400,
      'INVALID_MATCH_ID'
    );
  }
  return id;
};

export const validateSinceParam = (rawSince) => {
  if (rawSince === undefined || rawSince === '') {
    return 0;
  }

  if (typeof rawSince !== 'string' || !/^\d+$/.test(rawSince.trim())) {
    throw new AppError('Query parameter "since" must be a non-negative integer', 400, 'INVALID_SINCE');
  }

  const parsed = Number(rawSince.trim());
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new AppError('Query parameter "since" must be a non-negative integer', 400, 'INVALID_SINCE');
  }

  return parsed;
};

export const validateLimitParam = (rawLimit) => {
  if (rawLimit === undefined || rawLimit === '') {
    return DEFAULT_BALL_LIMIT;
  }

  if (typeof rawLimit !== 'string' || !/^\d+$/.test(rawLimit.trim())) {
    throw new AppError(
      `Query parameter "limit" must be an integer between 1 and ${MAX_BALL_LIMIT}`,
      400,
      'INVALID_LIMIT'
    );
  }

  const parsed = Number(rawLimit.trim());
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_BALL_LIMIT) {
    throw new AppError(
      `Query parameter "limit" must be an integer between 1 and ${MAX_BALL_LIMIT}`,
      400,
      'INVALID_LIMIT'
    );
  }

  return parsed;
};

export const validateSimulateBody = (body) => {
  if (body === undefined || body === null) {
    return { action: 'step', intervalMs: undefined };
  }

  if (typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError('Request body must be a JSON object', 400, 'VALIDATION_ERROR');
  }

  const action = body.action === undefined ? 'step' : String(body.action).trim().toLowerCase();
  if (!VALID_SIMULATION_ACTIONS.has(action)) {
    throw new AppError(
      'Invalid simulation action. Allowed values: start, stop, step, status',
      400,
      'INVALID_SIMULATION_ACTION'
    );
  }

  let intervalMs;
  if (body.intervalMs !== undefined) {
    const parsed = Number(body.intervalMs);
    if (!Number.isInteger(parsed) || parsed < MIN_INTERVAL_MS || parsed > MAX_INTERVAL_MS) {
      throw new AppError(
        `intervalMs must be an integer between ${MIN_INTERVAL_MS} and ${MAX_INTERVAL_MS}`,
        400,
        'VALIDATION_ERROR'
      );
    }
    intervalMs = parsed;
  }

  return { action, intervalMs };
};
