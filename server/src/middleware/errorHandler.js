import { env } from '../config/env.js';

const SENSITIVE_PATTERN = /postgres(?:ql)?:\/\/\S+/gi;

const sanitizeMessage = (message) => {
  if (typeof message !== 'string') {
    return 'Unexpected error';
  }
  return message.replace(SENSITIVE_PATTERN, '[REDACTED_DATABASE_URL]');
};

export const errorHandler = (err, req, res, _next) => {
  // Handle malformed JSON request bodies produced by express.json()
  if (err?.type === 'entity.parse.failed' || (err instanceof SyntaxError && err.status === 400)) {
    return res.status(400).json({
      status: 'error',
      code: 'INVALID_JSON',
      message: 'Malformed JSON payload',
    });
  }

  // Handle CORS origin rejection cleanly
  if (err?.code === 'CORS_NOT_ALLOWED') {
    return res.status(403).json({
      status: 'error',
      code: 'CORS_NOT_ALLOWED',
      message: 'Origin not allowed by CORS policy',
    });
  }

  const isOperational = Boolean(err?.isOperational);
  const statusCode = isOperational && Number.isInteger(err.statusCode) ? err.statusCode : 500;
  const code = isOperational && err.code ? err.code : 'INTERNAL_ERROR';

  // Log server-side with sanitized text so credentials are never leaked
  if (statusCode >= 500) {
    console.error(
      `[ERROR] ${req.method} ${req.originalUrl} -> ${statusCode}:`,
      sanitizeMessage(err?.message)
    );
    if (env.isDevelopment && err?.stack) {
      console.error(sanitizeMessage(err.stack));
    }
  }

  return res.status(statusCode).json({
    status: 'error',
    code,
    message: isOperational ? sanitizeMessage(err.message) : 'Internal server error',
  });
};
