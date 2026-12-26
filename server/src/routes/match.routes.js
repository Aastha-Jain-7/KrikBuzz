import { Router } from 'express';
import { getMatchBalls, listMatches, simulateMatch } from '../controllers/match.controller.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import chatRouter from './chat.routes.js';
import predictionRouter from './prediction.routes.js';

const router = Router();

router.get('/', listMatches);
router.get('/:id/balls', getMatchBalls);
router.post('/:id/simulate', requireAuth, requireRole('ADMIN'), simulateMatch);
router.use('/:id', predictionRouter);
router.use('/:id', chatRouter);

export default router;
