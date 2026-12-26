import { findSafeUserById } from '../services/auth.service.js';
import { AppError } from '../utils/AppError.js';
import { verifyAccessToken } from '../utils/jwt.js';

const extractBearerToken = (authHeader) => {
  if (typeof authHeader !== 'string') {
    return null;
  }

  const parts = authHeader.trim().split(/\s+/);
  if (parts.length !== 2 || parts[0].toLowerCase() !== 'bearer' || !parts[1]) {
    return null;
  }

  return parts[1];
};

export const requireAuth = async (req, _res, next) => {
  const token = extractBearerToken(req.headers.authorization);
  if (!token) {
    return next(new AppError('Authentication token is required', 401, 'UNAUTHORIZED'));
  }

  let payload;
  try {
    payload = verifyAccessToken(token);
  } catch (err) {
    const code = err?.name === 'TokenExpiredError' ? 'TOKEN_EXPIRED' : 'INVALID_TOKEN';
    return next(new AppError('Invalid or expired authentication token', 401, code));
  }

  if (!payload || typeof payload.sub !== 'string' || !payload.sub) {
    return next(new AppError('Invalid authentication token payload', 401, 'INVALID_TOKEN'));
  }

  const user = await findSafeUserById(payload.sub);
  if (!user) {
    return next(new AppError('Authentication failed: user no longer exists', 401, 'UNAUTHORIZED'));
  }

  req.user = user;
  return next();
};

export const requireRole = (...allowedRoles) => {
  const allowed = new Set(allowedRoles);

  return (req, _res, next) => {
    if (!req.user) {
      return next(new AppError('Authentication required', 401, 'UNAUTHORIZED'));
    }

    if (!allowed.has(req.user.role)) {
      return next(new AppError('Insufficient permissions for this action', 403, 'FORBIDDEN'));
    }

    return next();
  };
};
