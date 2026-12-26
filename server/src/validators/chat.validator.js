import { AppError } from '../utils/AppError.js';

const MAX_CHAT_LENGTH = 300;
const MIN_QUESTION_LENGTH = 3;
const MAX_QUESTION_LENGTH = 300;
const DEFAULT_CHAT_LIMIT = 50;
const MAX_CHAT_LIMIT = 100;

export const validateChatInput = (body) => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError('Request body must be a JSON object', 400, 'VALIDATION_ERROR');
  }

  const text = typeof body.text === 'string' ? body.text.trim() : '';
  if (text.length < 1 || text.length > MAX_CHAT_LENGTH) {
    throw new AppError(
      `Chat message must be between 1 and ${MAX_CHAT_LENGTH} characters`,
      400,
      'VALIDATION_ERROR'
    );
  }

  // Intentionally return only `text` so clients cannot impersonate another userId/role
  return { text };
};

export const validateChatPagination = (query = {}) => {
  let limit = DEFAULT_CHAT_LIMIT;
  if (query.limit !== undefined && query.limit !== '') {
    if (typeof query.limit !== 'string' || !/^\d+$/.test(query.limit.trim())) {
      throw new AppError(
        `Query parameter "limit" must be an integer between 1 and ${MAX_CHAT_LIMIT}`,
        400,
        'VALIDATION_ERROR'
      );
    }
    const parsed = Number(query.limit.trim());
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_CHAT_LIMIT) {
      throw new AppError(
        `Query parameter "limit" must be an integer between 1 and ${MAX_CHAT_LIMIT}`,
        400,
        'VALIDATION_ERROR'
      );
    }
    limit = parsed;
  }

  let before;
  if (query.before !== undefined && query.before !== '') {
    const parsedDate = new Date(query.before);
    if (Number.isNaN(parsedDate.getTime())) {
      throw new AppError(
        'Query parameter "before" must be a valid ISO timestamp',
        400,
        'VALIDATION_ERROR'
      );
    }
    before = parsedDate;
  }

  return { limit, before };
};

export const validateAskQuestionInput = (body) => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError('Request body must be a JSON object', 400, 'VALIDATION_ERROR');
  }

  const question = typeof body.question === 'string' ? body.question.trim() : '';
  if (question.length < MIN_QUESTION_LENGTH || question.length > MAX_QUESTION_LENGTH) {
    throw new AppError(
      `Question must be between ${MIN_QUESTION_LENGTH} and ${MAX_QUESTION_LENGTH} characters`,
      400,
      'VALIDATION_ERROR'
    );
  }

  return { question };
};

export const validateInningsParam = (rawInnings) => {
  if (rawInnings !== '1' && rawInnings !== '2') {
    throw new AppError('Innings parameter must be 1 or 2', 400, 'VALIDATION_ERROR');
  }
  return Number(rawInnings);
};
