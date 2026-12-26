import { checkDatabaseHealth } from '../services/health.service.js';

export const getHealth = (_req, res) => {
  res.status(200).json({ status: 'ok' });
};

export const getDatabaseHealth = async (_req, res) => {
  try {
    await checkDatabaseHealth();
    return res.status(200).json({
      status: 'ok',
      database: 'connected',
    });
  } catch (err) {
    console.error('[HEALTH] Database connectivity check failed:', err?.code || 'DB_ERROR');
    return res.status(503).json({
      status: 'error',
      database: 'unavailable',
    });
  }
};
