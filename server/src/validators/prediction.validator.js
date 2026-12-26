import { PredictionBucket } from '../generated/prisma/enums.ts';
import { AppError } from '../utils/AppError.js';

export const BUCKET_LABEL_TO_ENUM = Object.freeze({
  '0-5': PredictionBucket.RUNS_0_5,
  '6-10': PredictionBucket.RUNS_6_10,
  '11+': PredictionBucket.RUNS_11_PLUS,
});

export const BUCKET_ENUM_TO_LABEL = Object.freeze({
  [PredictionBucket.RUNS_0_5]: '0-5',
  [PredictionBucket.RUNS_6_10]: '6-10',
  [PredictionBucket.RUNS_11_PLUS]: '11+',
});

export const ORDERED_BUCKETS = Object.freeze([
  PredictionBucket.RUNS_0_5,
  PredictionBucket.RUNS_6_10,
  PredictionBucket.RUNS_11_PLUS,
]);

export const formatPredictionBucket = (bucketEnum) =>
  BUCKET_ENUM_TO_LABEL[bucketEnum] ?? bucketEnum;

export const validatePredictionInput = (body, { maxOvers = 20 } = {}) => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError('Request body must be a JSON object', 400, 'VALIDATION_ERROR');
  }

  const innings = body.innings;
  if (!Number.isInteger(innings) || (innings !== 1 && innings !== 2)) {
    throw new AppError('innings must be integer 1 or 2', 400, 'VALIDATION_ERROR');
  }

  const over = body.over;
  if (!Number.isInteger(over) || over < 1 || over > maxOvers) {
    throw new AppError(`over must be an integer between 1 and ${maxOvers}`, 400, 'VALIDATION_ERROR');
  }

  const rawBucket = typeof body.bucket === 'string' ? body.bucket.trim() : '';
  const bucketEnum = BUCKET_LABEL_TO_ENUM[rawBucket];
  if (!bucketEnum) {
    throw new AppError(
      'Invalid prediction bucket. Allowed values: "0-5", "6-10", "11+"',
      400,
      'INVALID_BUCKET'
    );
  }

  // Intentionally return only whitelisted fields so clients cannot spoof points/userId/match state
  return {
    innings,
    over,
    bucket: bucketEnum,
    bucketLabel: rawBucket,
  };
};
