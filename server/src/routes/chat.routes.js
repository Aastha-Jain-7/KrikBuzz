import { Router } from 'express';
import {
  askMatch,
  createChatMessage,
  getInningsSummary,
  listChatMessages,
} from '../controllers/chat.controller.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { askMatchLimiter, chatMessageLimiter } from '../middleware/rateLimiters.js';

const router = Router({ mergeParams: true });

router.get('/chat', listChatMessages);
router.post('/chat', requireAuth, requireRole('FAN'), chatMessageLimiter, createChatMessage);
router.post('/ask', requireAuth, askMatchLimiter, askMatch);
router.get('/innings/:innings/summary', getInningsSummary);

export default router;
