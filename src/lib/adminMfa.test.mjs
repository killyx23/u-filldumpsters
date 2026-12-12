import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  clearAdminPasswordResetReturn,
  decideAdminMfaView,
  getTotpFriendlyName,
  getTotpIssuer,
  isInvalidSessionError,
  needsAuthenticatorBeforePasswordChange,
  parseJwtAal,
  peekAdminPasswordResetReturn,
  rememberAdminPasswordResetReturn,
  resolveAdminMfaReturnPath,
  toQrImageSrc,
} from './adminMfa.js';

test('aal1 with no verified TOTP shows enroll QR', () => {
  assert.equal(decideAdminMfaView({ currentAal: 'aal1', verifiedTotpCount: 0 }), 'enroll');
});

test('aal1 with a verified TOTP shows challenge, not a new QR', () => {
  assert.equal(decideAdminMfaView({ currentAal: 'aal1', verifiedTotpCount: 1 }), 'challenge');
});

test('aal2 with verified TOTP goes to dashboard', () => {
  assert.equal(decideAdminMfaView({ currentAal: 'aal2', verifiedTotpCount: 1 }), 'dashboard');
});

test('password recovery with a verified TOTP cannot enroll or skip to the dashboard', () => {
  assert.equal(
    decideAdminMfaView({ currentAal: 'aal1', verifiedTotpCount: 1, isPasswordRecovery: true }),
    'challenge',
  );
  assert.equal(
    decideAdminMfaView({ currentAal: 'aal2', verifiedTotpCount: 1, isPasswordRecovery: true }),
    'challenge',
  );
});

test('password change waits for an authenticator only when the next level is aal2', () => {
  assert.equal(
    needsAuthenticatorBeforePasswordChange({ currentLevel: 'aal1', nextLevel: 'aal2' }),
    true,
  );
  assert.equal(
    needsAuthenticatorBeforePasswordChange({ currentLevel: 'aal2', nextLevel: 'aal2' }),
    false,
  );
  assert.equal(
    needsAuthenticatorBeforePasswordChange({ currentLevel: 'aal1', nextLevel: 'aal1' }),
    false,
  );
  assert.equal(needsAuthenticatorBeforePasswordChange(null), false);
});

test('MFA return path survives a reload via session storage', () => {
  const storage = new Map();
  const sessionStorage = {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
    removeItem: (key) => storage.delete(key),
  };
  assert.equal(resolveAdminMfaReturnPath(undefined, sessionStorage), '/admin/dashboard');
  rememberAdminPasswordResetReturn(sessionStorage);
  assert.equal(peekAdminPasswordResetReturn(sessionStorage), '/admin-reset-password');
  assert.equal(resolveAdminMfaReturnPath(undefined, sessionStorage), '/admin-reset-password');
  assert.equal(
    resolveAdminMfaReturnPath('/admin-reset-password', sessionStorage),
    '/admin-reset-password',
  );
  clearAdminPasswordResetReturn(sessionStorage);
  assert.equal(resolveAdminMfaReturnPath(undefined, sessionStorage), '/admin/dashboard');
});

test('password recovery with no authenticator still enrolls', () => {
  assert.equal(
    decideAdminMfaView({ currentAal: 'aal1', verifiedTotpCount: 0, isPasswordRecovery: true }),
    'enroll',
  );
});

test('parseJwtAal reads aal from a JWT payload', () => {
  const payload = Buffer.from(JSON.stringify({ aal: 'aal2' })).toString('base64url');
  const token = `eyJhbGciOiJub25lIn0.${payload}.x`;
  assert.equal(parseJwtAal(token), 'aal2');
  assert.equal(parseJwtAal('not-a-jwt'), 'aal1');
});

test('toQrImageSrc prefixes SVG QR codes', () => {
  assert.equal(toQrImageSrc('data:image/svg+xml;utf-8,abc'), 'data:image/svg+xml;utf-8,abc');
  assert.match(toQrImageSrc('<svg></svg>'), /^data:image\/svg\+xml/);
});

test('isInvalidSessionError detects stale Supabase sessions', () => {
  assert.equal(
    isInvalidSessionError(new Error('Session from session_id claim in JWT does not exist')),
    true,
  );
  assert.equal(isInvalidSessionError(new Error('Invalid login credentials')), false);
});

test('getTotpIssuer defaults to production label outside Vite DEV', () => {
  assert.equal(getTotpIssuer(), 'U-Fill Dumpsters');
});

test('getTotpFriendlyName defaults to U-Fill Prod outside Vite DEV', () => {
  assert.equal(getTotpFriendlyName(), 'U-Fill Prod');
  assert.equal(getTotpFriendlyName('2026-09-05'), 'U-Fill Prod 2026-09-05');
});
