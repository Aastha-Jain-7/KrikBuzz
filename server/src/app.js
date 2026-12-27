import cors from 'cors';
import express from 'express';
import { env } from './config/env.js';
import { errorHandler } from './middleware/errorHandler.js';
import { notFoundHandler } from './middleware/notFound.js';
import { requestLogger } from './middleware/requestLogger.js';
import apiRouter from './routes/index.js';
import { AppError } from './utils/AppError.js';

const app = express();

if (env.isProduction) {
  // Trust the first reverse-proxy hop (Render/Railway/etc.) so rate limiters see real client IPs
  app.set('trust proxy', 1);
}

const corsOptions = {
  origin: (origin, callback) => {
    // Allow non-browser clients (curl, health probes, server-to-server) with no Origin header
    if (!origin || env.clientUrls.includes(origin)) {
      return callback(null, true);
    }
    return callback(new AppError('Origin not allowed by CORS policy', 403, 'CORS_NOT_ALLOWED'));
  },
  credentials: true,
};

app.disable('x-powered-by');
app.use(requestLogger);
app.use(cors(corsOptions));
app.use(express.json({ limit: '1mb' }));

app.use('/api', apiRouter);

app.use(notFoundHandler);
app.use(errorHandler);

export default app;
