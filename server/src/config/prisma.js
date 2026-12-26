import pg from 'pg';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '../generated/prisma/client.ts';
import { env } from './env.js';

const { Pool } = pg;

const getSchemaFromUrl = (connectionString) => {
  try {
    const parsed = new URL(connectionString);
    return parsed.searchParams.get('schema') || 'public';
  } catch {
    return 'public';
  }
};

const globalForPrisma = globalThis;

const createPool = () =>
  new Pool({
    connectionString: env.databaseUrl,
    max: 10,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000,
  });

const createPrismaClient = (pgPool) => {
  const adapter = new PrismaPg(pgPool, {
    schema: getSchemaFromUrl(env.databaseUrl),
    disposeExternalPool: false,
    onPoolError: (err) => {
      console.error('[DB] Unexpected PostgreSQL pool error:', err.message);
    },
  });

  return new PrismaClient({
    adapter,
    log: env.isDevelopment ? ['warn', 'error'] : ['error'],
  });
};

export const pool = globalForPrisma.__krikbuzzPgPool ?? createPool();
export const prisma = globalForPrisma.__krikbuzzPrisma ?? createPrismaClient(pool);

if (!env.isProduction) {
  globalForPrisma.__krikbuzzPgPool = pool;
  globalForPrisma.__krikbuzzPrisma = prisma;
}

let isDisconnecting = false;

export const connectDatabase = async () => {
  await prisma.$connect();
  await prisma.$queryRaw`SELECT 1`;
};

export const disconnectDatabase = async () => {
  if (isDisconnecting) {
    return;
  }
  isDisconnecting = true;

  try {
    await prisma.$disconnect();
    if (!pool.ended) {
      await pool.end();
    }
  } finally {
    isDisconnecting = false;
  }
};
