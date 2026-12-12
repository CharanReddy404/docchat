import { afterAll, describe, expect, it } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/http/app.js';
import { prisma, dbReachable } from './helpers/db.js';

/**
 * Exercises the auth endpoints through the real Express app and database.
 * Needs a reachable Postgres with the schema; skips automatically otherwise.
 */
const maybe = (await dbReachable()) ? describe : describe.skip;

maybe('auth endpoints', () => {
  const app = createApp();
  const email = `auth_${Date.now()}@test.local`;
  const password = 'correct horse battery staple';

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('signup returns the user and sets an httpOnly session cookie', async () => {
    const res = await request(app).post('/api/auth/signup').send({ email, password });
    expect(res.status).toBe(201);
    expect(res.body.user.email).toBe(email);
    const cookie = res.headers['set-cookie']?.[0] ?? '';
    expect(cookie).toContain('session=');
    expect(cookie.toLowerCase()).toContain('httponly');
  });

  it('rejects a short password before touching the DB', async () => {
    const res = await request(app)
      .post('/api/auth/signup')
      .send({ email: 'x@y.com', password: 'short' });
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('invalid_input');
  });

  it('rejects a duplicate email', async () => {
    const res = await request(app).post('/api/auth/signup').send({ email, password });
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('email_taken');
  });

  it('login fails with the wrong password', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .send({ email, password: 'not the password' });
    expect(res.status).toBe(401);
  });

  it('login fails for an unknown email (same 401, no enumeration)', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .send({ email: 'nobody@test.local', password });
    expect(res.status).toBe(401);
  });

  it('/me requires authentication', async () => {
    const res = await request(app).get('/api/me');
    expect(res.status).toBe(401);
  });

  it('change password: wrong current 401, then old fails and new works', async () => {
    const pwEmail = `pw_${Date.now()}@test.local`;
    const newPassword = 'a brand new long passphrase';
    const agent = request.agent(app);
    await agent.post('/api/auth/signup').send({ email: pwEmail, password });

    const bad = await agent
      .patch('/api/me/password')
      .send({ currentPassword: 'wrong', newPassword });
    expect(bad.status).toBe(401);

    const ok = await agent
      .patch('/api/me/password')
      .send({ currentPassword: password, newPassword });
    expect(ok.status).toBe(204);

    const oldLogin = await request(app).post('/api/auth/login').send({ email: pwEmail, password });
    expect(oldLogin.status).toBe(401);

    const newLogin = await request(app)
      .post('/api/auth/login')
      .send({ email: pwEmail, password: newPassword });
    expect(newLogin.status).toBe(200);
  });

  it('full session: login → /me → delete account → /me 401', async () => {
    const agent = request.agent(app);

    const login = await agent.post('/api/auth/login').send({ email, password });
    expect(login.status).toBe(200);

    const me = await agent.get('/api/me');
    expect(me.status).toBe(200);
    expect(me.body.user.email).toBe(email);
    expect(me.body.usage.chatLimit).toBeGreaterThan(0);

    // Wrong password can't delete.
    const badDelete = await agent.delete('/api/me').send({ password: 'wrong' });
    expect(badDelete.status).toBe(401);

    const del = await agent.delete('/api/me').send({ password });
    expect(del.status).toBe(204);

    // Cookie cleared and account gone.
    const after = await agent.get('/api/me');
    expect(after.status).toBe(401);
  });
});
