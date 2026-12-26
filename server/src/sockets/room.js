import { AppError } from '../utils/AppError.js';
import { validateMatchId, validateSinceParam } from '../validators/match.validator.js';

export const getMatchRoom = (matchId) => `match:${matchId}`;

const normalizeSinceInput = (rawSince) => {
  if (rawSince === undefined || rawSince === null || rawSince === '') {
    return undefined;
  }
  if (typeof rawSince === 'number') {
    if (!Number.isSafeInteger(rawSince) || rawSince < 0) {
      throw new AppError('Parameter "since" must be a non-negative integer', 400, 'INVALID_SINCE');
    }
    return String(rawSince);
  }
  return rawSince;
};

/**
 * Validates a join/subscribe payload (used for both handshake params and `match:join`).
 */
export const parseMatchSubscriptionInput = (input = {}) => {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new AppError('Subscription payload must be an object', 400, 'VALIDATION_ERROR');
  }

  const matchId = validateMatchId(input.matchId);
  const since = validateSinceParam(normalizeSinceInput(input.since));

  return { matchId, since };
};

/**
 * Extracts optional `matchId` and `since` parameters from the Socket.IO handshake.
 * Checks `handshake.auth` first, then `handshake.query`.
 * Returns `null` if no `matchId` was provided on connect (client may join later via `match:join`).
 */
export const extractHandshakeSubscription = (handshake) => {
  const auth = handshake?.auth && typeof handshake.auth === 'object' ? handshake.auth : {};
  const query = handshake?.query && typeof handshake.query === 'object' ? handshake.query : {};

  const rawMatchId = auth.matchId !== undefined ? auth.matchId : query.matchId;
  if (rawMatchId === undefined || rawMatchId === null || rawMatchId === '') {
    return null;
  }

  const rawSince = auth.since !== undefined ? auth.since : query.since;
  return parseMatchSubscriptionInput({ matchId: rawMatchId, since: rawSince });
};
