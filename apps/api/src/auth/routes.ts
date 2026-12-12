import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { signupInput, loginInput, deleteAccountInput, changePasswordInput } from '@docchat/shared';
import * as auth from './service.js';
import { SESSION_COOKIE, signSession, sessionCookieOptions } from './jwt.js';
import { requireAuth, userId } from './middleware.js';

// Throttle credential endpoints per IP to blunt brute-force / enumeration.
const authLimiter = rateLimit({
  windowMs: 60_000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: { code: 'rate_limited', message: 'Too many attempts. Try again in a minute.' },
  },
});

export const authRouter = Router();

authRouter.post('/auth/signup', authLimiter, async (req, res) => {
  const { email, password } = signupInput.parse(req.body);
  const user = await auth.signup(email, password);
  res.cookie(SESSION_COOKIE, await signSession(user.id), sessionCookieOptions());
  res.status(201).json({ user });
});

authRouter.post('/auth/login', authLimiter, async (req, res) => {
  const { email, password } = loginInput.parse(req.body);
  const user = await auth.login(email, password);
  res.cookie(SESSION_COOKIE, await signSession(user.id), sessionCookieOptions());
  res.json({ user });
});

authRouter.post('/auth/logout', (_req, res) => {
  res.clearCookie(SESSION_COOKIE, { path: '/' });
  res.sendStatus(204);
});

authRouter.get('/me', requireAuth, async (req, res) => {
  res.json(await auth.getMe(userId(req)));
});

authRouter.patch('/me/password', requireAuth, async (req, res) => {
  const { currentPassword, newPassword } = changePasswordInput.parse(req.body);
  await auth.changePassword(userId(req), currentPassword, newPassword);
  res.sendStatus(204);
});

authRouter.delete('/me', requireAuth, async (req, res) => {
  const { password } = deleteAccountInput.parse(req.body);
  await auth.deleteAccount(userId(req), password);
  res.clearCookie(SESSION_COOKIE, { path: '/' });
  res.sendStatus(204);
});
