import { Router } from 'express';
import { getMatchBalls, listMatches, simulateMatch } from '../controllers/match.controller.js';
import { requireAuth, requireRole } from '../middleware/auth.js';

const router = Router();

router.get('/', listMatches);
router.get('/:id/balls', getMatchBalls);
router.post('/:id/simulate', requireAuth, requireRole('ADMIN'), simulateMatch);

export default router;
