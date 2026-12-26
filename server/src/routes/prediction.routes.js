import { Router } from 'express';
import {
  createPrediction,
  getLeaderboard,
  getMyPredictions,
} from '../controllers/prediction.controller.js';
import { requireAuth, requireRole } from '../middleware/auth.js';

const router = Router({ mergeParams: true });

router.post('/predictions', requireAuth, requireRole('FAN'), createPrediction);
router.get('/predictions/me', requireAuth, getMyPredictions);
router.get('/leaderboard', getLeaderboard);

export default router;
