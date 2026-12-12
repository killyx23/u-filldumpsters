import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ADMIN_IDLE_MS, adminAuthStorage, isAdminIdle } from './adminSessionPolicy.js';

const stores = { localStorage: 'local', sessionStorage: 'session' };

test('admin hosts use sessionStorage', () => {
  assert.equal(adminAuthStorage('admin.localhost', stores), 'session');
  assert.equal(adminAuthStorage('admin.u-filldumpsters.com', stores), 'session');
});

test('customer hosts keep localStorage', () => {
  assert.equal(adminAuthStorage('localhost', stores), 'local');
  assert.equal(adminAuthStorage('u-filldumpsters.com', stores), 'local');
});

test('admin idle trips at 30 minutes and not before', () => {
  const start = 1_000_000;
  assert.equal(isAdminIdle(start, start + ADMIN_IDLE_MS - 1), false);
  assert.equal(isAdminIdle(start, start + ADMIN_IDLE_MS), true);
});
