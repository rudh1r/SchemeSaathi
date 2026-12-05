const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');

const config = require('../src/config');
const { HttpError, str, email, int, object } = require('../src/http/validate');
const { optionalAuth, requireAuth } = require('../src/middleware/auth');
const { rateLimit } = require('../src/middleware/rateLimit');

function responseMock() {
  return {
    headers: {},
    statusCode: 200,
    body: null,
    set(key, value) { this.headers[key] = value; return this; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

test('HTTP validators trim and bound text, normalise email, and reject malformed shapes', () => {
  assert.equal(str('  help  ', 'query', { required: true, min: 2 }), 'help');
  assert.equal(email('TEST@EXAMPLE.COM'), 'test@example.com');
  assert.equal(int('5', 'limit', { min: 1, max: 10 }), 5);
  assert.deepEqual(object({ state: 'Bihar' }, 'filters'), { state: 'Bihar' });
  assert.throws(() => str(5, 'query'), HttpError);
  assert.throws(() => email('not-an-email'), HttpError);
  assert.throws(() => int('1.5', 'limit'), HttpError);
  assert.throws(() => object([], 'profile'), HttpError);
});

test('optional auth ignores invalid tokens and verifies valid bearer tokens', () => {
  const req = { headers: { authorization: 'Bearer malformed' } };
  let called = false;
  optionalAuth(req, {}, () => { called = true; });
  assert.equal(called, true);
  assert.equal(req.user, null);

  const token = jwt.sign({ sub: 'test-user' }, config.jwtSecret, { expiresIn: '1m' });
  const authenticated = { headers: { authorization: `Bearer ${token}` } };
  optionalAuth(authenticated, {}, () => {});
  assert.equal(authenticated.user.sub, 'test-user');
});

test('required auth rejects anonymous requests and allows an authenticated request', () => {
  const anonymousResponse = responseMock();
  let nextCalls = 0;
  requireAuth({}, anonymousResponse, () => { nextCalls += 1; });
  assert.equal(anonymousResponse.statusCode, 401);
  assert.equal(nextCalls, 0);

  requireAuth({ user: { sub: 'user' } }, responseMock(), () => { nextCalls += 1; });
  assert.equal(nextCalls, 1);
});

test('rate limiter allows the configured count and returns Retry-After at the limit', () => {
  const middleware = rateLimit({ windowMs: 10_000, max: 2 });
  const req = { ip: `rate-limit-test-${Math.random()}`, socket: {} };
  let nextCalls = 0;

  for (let i = 0; i < 2; i += 1) {
    const res = responseMock();
    middleware(req, res, () => { nextCalls += 1; });
    assert.equal(res.statusCode, 200);
  }

  const blocked = responseMock();
  middleware(req, blocked, () => { nextCalls += 1; });
  assert.equal(blocked.statusCode, 429);
  assert.ok(Number(blocked.headers['Retry-After']) > 0);
  assert.equal(nextCalls, 2);
});
