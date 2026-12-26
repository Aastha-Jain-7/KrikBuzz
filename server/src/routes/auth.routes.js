import { Router } from 'express';
import { login, signup } from '../controllers/auth.controller.js';
import { loginLimiter, signupLimiter } from '../middleware/rateLimiters.js';

const router = Router();

router.post('/signup', signupLimiter, signup);
router.post('/login', loginLimiter, login);

export default router;
