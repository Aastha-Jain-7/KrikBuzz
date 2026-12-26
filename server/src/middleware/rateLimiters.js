import { ipKeyGenerator, rateLimit } from 'express-rate-limit';

const rateLimitHandler = (_req, res) =>
  res.status(429).json({
    status: 'error',
    code: 'RATE_LIMITED',
    message: 'Too many authentication attempts. Please try again later.',
  });

export const signupLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  handler: rateLimitHandler,
});

export const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  handler: rateLimitHandler,
});

export const chatMessageLimiter = rateLimit({
  windowMs: 10 * 1000,
  max: 5,
  keyGenerator: (req) => (req.user?.id ? `user:${req.user.id}` : ipKeyGenerator(req.ip)),
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  handler: (_req, res) =>
    res.status(429).json({
      status: 'error',
      code: 'CHAT_RATE_LIMITED',
      message: 'Too many chat messages. Limit is 5 messages per 10 seconds.',
    }),
});

export const askMatchLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 12,
  keyGenerator: (req) => (req.user?.id ? `user:${req.user.id}` : ipKeyGenerator(req.ip)),
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  handler: (_req, res) =>
    res.status(429).json({
      status: 'error',
      code: 'ASK_RATE_LIMITED',
      message: 'Too many questions. Please wait a moment before asking again.',
    }),
});
