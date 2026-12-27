import 'dotenv/config';

const parsePort = (rawPort, fallback = 5000) => {
  if (rawPort === undefined || rawPort === '') {
    return fallback;
  }

  const parsed = Number(rawPort);
  if (!Number.isInteger(parsed) || parsed <= 0 || parsed > 65535) {
    throw new Error(`Invalid PORT value: "${rawPort}". Expected an integer between 1 and 65535.`);
  }

  return parsed;
};

const parsePositiveInt = (name, rawValue, fallback, { min = 1, max = 31 } = {}) => {
  if (rawValue === undefined || rawValue === '') {
    return fallback;
  }

  const parsed = Number(rawValue);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`Invalid ${name} value: "${rawValue}". Expected an integer between ${min} and ${max}.`);
  }

  return parsed;
};

const parseBoolean = (rawValue, fallback = true) => {
  if (rawValue === undefined || rawValue === '') {
    return fallback;
  }
  return ['true', '1', 'yes', 'on'].includes(String(rawValue).trim().toLowerCase());
};

const parseAllowedOrigins = (rawOrigins) => {
  const value = rawOrigins || 'http://localhost:5173';
  return value
    .split(',')
    .map((origin) => origin.trim().replace(/\/+$/, ''))
    .filter(Boolean);
};

const requireEnv = (name) => {
  const value = process.env[name];
  if (!value || value.trim() === '') {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
};

const requireJwtSecret = () => {
  const secret = requireEnv('JWT_SECRET');
  if (secret.length < 32) {
    throw new Error('JWT_SECRET must be at least 32 characters long.');
  }
  return secret;
};

const nodeEnv = process.env.NODE_ENV || 'development';
const clientUrls = parseAllowedOrigins(process.env.CLIENT_URL);

export const env = Object.freeze({
  nodeEnv,
  isProduction: nodeEnv === 'production',
  isDevelopment: nodeEnv === 'development',
  port: parsePort(process.env.PORT, 5000),
  databaseUrl: requireEnv('DATABASE_URL'),
  clientUrl: clientUrls[0],
  clientUrls,
  jwtSecret: requireJwtSecret(),
  jwtExpiresIn: process.env.JWT_EXPIRES_IN?.trim() || '24h',
  bcryptSaltRounds: parsePositiveInt('BCRYPT_SALT_ROUNDS', process.env.BCRYPT_SALT_ROUNDS, 12, {
    min: 10,
    max: 15,
  }),
  simulatorEnabled: parseBoolean(process.env.SIMULATOR_ENABLED, true),
  simulatorIntervalMs: parsePositiveInt(
    'SIMULATOR_INTERVAL_MS',
    process.env.SIMULATOR_INTERVAL_MS,
    3000,
    { min: 500, max: 60000 }
  ),
  matchMaxOvers: parsePositiveInt('MATCH_MAX_OVERS', process.env.MATCH_MAX_OVERS, 20, {
    min: 1,
    max: 50,
  }),
  demoAutoCycle: parseBoolean(process.env.DEMO_AUTO_CYCLE, nodeEnv === 'production'),
  demoResetDelayMs: parsePositiveInt(
    'DEMO_RESET_DELAY_MS',
    process.env.DEMO_RESET_DELAY_MS,
    25000,
    { min: 1000, max: 300000 }
  ),
  geminiApiKey: process.env.GEMINI_API_KEY?.trim() || '',
  geminiModel: process.env.GEMINI_MODEL?.trim() || 'gemini-2.0-flash',
  aiTimeoutMs: parsePositiveInt('AI_TIMEOUT_MS', process.env.AI_TIMEOUT_MS, 8000, {
    min: 1000,
    max: 30000,
  }),
});
