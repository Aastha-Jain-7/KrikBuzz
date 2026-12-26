import { AppError } from '../utils/AppError.js';
import { normalizeEmail } from '../utils/email.js';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_NAME_LENGTH = 2;
const MAX_NAME_LENGTH = 80;
const MAX_EMAIL_LENGTH = 254;
const MIN_PASSWORD_LENGTH = 8;
const MAX_PASSWORD_BYTES = 72; // bcrypt truncates input silently beyond 72 bytes

const assertPlainObject = (body) => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AppError('Request body must be a JSON object', 400, 'VALIDATION_ERROR');
  }
};

export const validateSignupInput = (body) => {
  assertPlainObject(body);

  const name = typeof body.name === 'string' ? body.name.trim() : '';
  const email = normalizeEmail(body.email);
  const password = typeof body.password === 'string' ? body.password : '';

  if (name.length < MIN_NAME_LENGTH || name.length > MAX_NAME_LENGTH) {
    throw new AppError(
      `Name must be between ${MIN_NAME_LENGTH} and ${MAX_NAME_LENGTH} characters`,
      400,
      'VALIDATION_ERROR'
    );
  }

  if (!email || email.length > MAX_EMAIL_LENGTH || !EMAIL_REGEX.test(email)) {
    throw new AppError('A valid email address is required', 400, 'VALIDATION_ERROR');
  }

  if (password.length < MIN_PASSWORD_LENGTH) {
    throw new AppError(
      `Password must be at least ${MIN_PASSWORD_LENGTH} characters long`,
      400,
      'VALIDATION_ERROR'
    );
  }

  if (Buffer.byteLength(password, 'utf8') > MAX_PASSWORD_BYTES) {
    throw new AppError(
      `Password must not exceed ${MAX_PASSWORD_BYTES} bytes`,
      400,
      'VALIDATION_ERROR'
    );
  }

  // Intentionally return only whitelisted fields so any supplied `role` is ignored
  return { name, email, password };
};

export const validateLoginInput = (body) => {
  assertPlainObject(body);

  const email = normalizeEmail(body.email);
  const password = typeof body.password === 'string' ? body.password : '';

  if (!email || !EMAIL_REGEX.test(email) || password.length === 0) {
    throw new AppError('Email and password are required', 400, 'VALIDATION_ERROR');
  }

  return { email, password };
};
