import { isAdminHostname } from '../utils/hostSplit.js';

/** Admin tab with no pointer, key, or scroll activity. */
export const ADMIN_IDLE_MS = 30 * 60 * 1000;

/**
 * Admin logins live in sessionStorage so closing the browser ends them.
 * Customer logins stay in localStorage.
 */
export function adminAuthStorage(hostname, stores) {
  if (isAdminHostname(hostname)) return stores.sessionStorage;
  return stores.localStorage;
}

export function isAdminIdle(lastActivityAt, now, idleMs = ADMIN_IDLE_MS) {
  if (!Number.isFinite(lastActivityAt) || !Number.isFinite(now)) return false;
  return now - lastActivityAt >= idleMs;
}
