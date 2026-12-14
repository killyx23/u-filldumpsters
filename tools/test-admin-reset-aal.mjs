/**
 * Local proof of the admin reset order:
 * authenticator code first when enrolled, then the new password.
 * Does not print tokens or passwords.
 */
import crypto from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { execSync } from 'node:child_process';
import { decideAdminMfaView, needsAuthenticatorBeforePasswordChange } from '../src/lib/adminMfa.js';

const REDIRECT = 'http://admin.localhost:3000/admin-reset-password';

function statusEnv() {
  const output = execSync('npx supabase status -o env', { encoding: 'utf8' });
  const values = {};
  for (const line of output.split('\n')) {
    const eq = line.indexOf('=');
    if (eq < 1 || line.startsWith('Stopped')) continue;
    values[line.slice(0, eq)] = line.slice(eq + 1).replace(/^"|"$/g, '');
  }
  return values;
}

function base32Decode(input) {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  const clean = input.replace(/=+$/g, '').toUpperCase().replace(/\s/g, '');
  let bits = '';
  for (const char of clean) {
    const value = alphabet.indexOf(char);
    if (value < 0) throw new Error('Invalid authenticator secret');
    bits += value.toString(2).padStart(5, '0');
  }
  const bytes = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) {
    bytes.push(Number.parseInt(bits.slice(i, i + 8), 2));
  }
  return Buffer.from(bytes);
}

function totp(secret) {
  const counter = Math.floor(Date.now() / 1000 / 30);
  const buffer = Buffer.alloc(8);
  buffer.writeBigUInt64BE(BigInt(counter));
  const hmac = crypto.createHmac('sha1', base32Decode(secret)).update(buffer).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code = (hmac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000;
  return String(code).padStart(6, '0');
}

function memoryStorage() {
  const values = new Map();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  };
}

function client(url, key) {
  return createClient(url, key, {
    auth: {
      persistSession: true,
      autoRefreshToken: false,
      storage: memoryStorage(),
    },
  });
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

async function sessionFromRecoveryLink(actionLink) {
  const response = await fetch(actionLink, { redirect: 'manual' });
  assert(response.status === 303, `recovery verify status ${response.status}`);
  const location = response.headers.get('location') || '';
  const fragment = new URL(location).hash.slice(1);
  const params = new URLSearchParams(fragment);
  const accessToken = params.get('access_token');
  const refreshToken = params.get('refresh_token');
  assert(accessToken && refreshToken, 'recovery redirect missing session');
  const redirect = new URL(location);
  assert(
    `${redirect.origin}${redirect.pathname}` === REDIRECT,
    `recovery landed on ${redirect.origin}${redirect.pathname}`,
  );
  return { accessToken, refreshToken };
}

async function authJson(url, anonKey, accessToken, method, path, body) {
  const response = await fetch(`${url}/auth/v1${path}`, {
    method,
    headers: {
      apikey: anonKey,
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  let parsed = {};
  try {
    parsed = await response.json();
  } catch {
    parsed = {};
  }
  return {
    status: response.status,
    body: parsed,
    code: parsed.error_code || parsed.error || parsed.msg || parsed.message || '',
  };
}

function assuranceFromTokenAndUser(accessToken, user) {
  const payload = JSON.parse(Buffer.from(accessToken.split('.')[1], 'base64url').toString());
  const currentLevel = payload.aal === 'aal2' ? 'aal2' : 'aal1';
  const verified = (user.factors || []).some((factor) => factor.status === 'verified');
  return {
    currentLevel,
    nextLevel: verified ? 'aal2' : currentLevel,
  };
}

async function invokeFunction(url, anonKey, accessToken, name, body) {
  const response = await fetch(`${url}/functions/v1/${name}`, {
    method: 'POST',
    headers: {
      apikey: anonKey,
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  });
  let parsed = {};
  try {
    parsed = await response.json();
  } catch {
    parsed = {};
  }
  return { status: response.status, body: parsed, error: parsed.error || '' };
}

async function updatePassword(url, anonKey, accessToken, password) {
  const response = await fetch(`${url}/auth/v1/user`, {
    method: 'PUT',
    headers: {
      apikey: anonKey,
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ password }),
  });
  let body = {};
  try {
    body = await response.json();
  } catch {
    body = {};
  }
  return { status: response.status, code: body.error_code || body.error || body.msg || '' };
}

async function main() {
  const env = statusEnv();
  const url = env.API_URL;
  const anonKey = env.ANON_KEY;
  const serviceKey = env.SERVICE_ROLE_KEY;
  assert(url && anonKey && serviceKey, 'local supabase status is missing keys');

  const admin = client(url, serviceKey);
  const stamp = Date.now();
  const enrolledEmail = `aal-enrolled-${stamp}@example.com`;
  const plainEmail = `aal-plain-${stamp}@example.com`;
  const password = `Test-${stamp}-Aa1`;
  const created = [];
  let step = 'start';

  try {
    for (const email of [enrolledEmail, plainEmail]) {
      step = `create ${email}`;
      const { data, error } = await admin.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
        app_metadata: { is_admin: true },
      });
      if (error) throw error;
      created.push(data.user.id);
    }

    const enrolled = client(url, anonKey);
    step = 'sign in enrolled';
    await enrolled.auth.getSession();
    const signIn = await enrolled.auth.signInWithPassword({ email: enrolledEmail, password });
    if (signIn.error) throw signIn.error;
    assert(signIn.data.session, 'sign-in did not return a session');
    const signedInToken = signIn.data.session.access_token;
    step = 'enroll totp';
    const enrolledFactor = await authJson(url, anonKey, signedInToken, 'POST', '/factors', {
      factor_type: 'totp',
      friendly_name: 'reset-test',
      issuer: 'U-Fill Reset Test',
    });
    assert(enrolledFactor.status === 200, `enroll status ${enrolledFactor.status} ${enrolledFactor.code}`);
    const secret = enrolledFactor.body.totp?.secret;
    const factorId = enrolledFactor.body.id;
    const challenge = await authJson(url, anonKey, signedInToken, 'POST', `/factors/${factorId}/challenge`, {});
    assert(challenge.status === 200, `challenge status ${challenge.status} ${challenge.code}`);
    const verified = await authJson(url, anonKey, signedInToken, 'POST', `/factors/${factorId}/verify`, {
      challenge_id: challenge.body.id,
      code: totp(secret),
    });
    assert(verified.status === 200, `verify status ${verified.status} ${verified.code}`);

    const enrolledLink = await admin.auth.admin.generateLink({
      type: 'recovery',
      email: enrolledEmail,
      options: { redirectTo: REDIRECT },
    });
    if (enrolledLink.error) throw enrolledLink.error;
    const enrolledSession = await sessionFromRecoveryLink(enrolledLink.data.properties.action_link);

    const beforeUser = await authJson(url, anonKey, enrolledSession.accessToken, 'GET', '/user');
    assert(beforeUser.status === 200, `recovery user lookup ${beforeUser.status}`);
    const beforeCode = assuranceFromTokenAndUser(enrolledSession.accessToken, beforeUser.body);
    const reloadedCode = assuranceFromTokenAndUser(enrolledSession.accessToken, beforeUser.body);
    assert(
      needsAuthenticatorBeforePasswordChange(beforeCode),
      `enrolled recovery should need a code, got ${beforeCode.currentLevel} -> ${beforeCode.nextLevel}`,
    );
    assert(
      needsAuthenticatorBeforePasswordChange(reloadedCode),
      'reloading with the same recovery session should still require the code',
    );
    const rejected = await updatePassword(url, anonKey, enrolledSession.accessToken, `${password}-new`);
    assert(rejected.status === 401, `enrolled AAL1 password update status ${rejected.status}`);
    assert(String(rejected.code).includes('insufficient_aal'), `expected insufficient_aal, got ${rejected.code}`);

    step = 'AAL1 function gates';
    const aal1Reset = await invokeFunction(url, anonKey, enrolledSession.accessToken, 'reset-admin-password', {
      email: plainEmail,
    });
    assert(
      aal1Reset.status === 403,
      `AAL1 reset-admin-password status ${aal1Reset.status} ${aal1Reset.error}`,
    );
    const aal1LostPhone = await invokeFunction(url, anonKey, enrolledSession.accessToken, 'reset-admin-password', {
      email: plainEmail,
      clear_authenticator: true,
    });
    assert(
      aal1LostPhone.status === 403,
      `AAL1 lost-phone reset-admin-password status ${aal1LostPhone.status} ${aal1LostPhone.error}`,
    );
    const aal1Create = await invokeFunction(url, anonKey, enrolledSession.accessToken, 'create-admin', {
      email: `aal-invite-${stamp}@example.com`,
    });
    assert(
      aal1Create.status === 403,
      `AAL1 create-admin status ${aal1Create.status} ${aal1Create.error}`,
    );

    const recoveryFactorId = (beforeUser.body.factors || []).find((factor) => factor.status === 'verified')?.id;
    assert(recoveryFactorId, 'enrolled admin has no verified factor after recovery');
    const recoveryChallenge = await authJson(
      url,
      anonKey,
      enrolledSession.accessToken,
      'POST',
      `/factors/${recoveryFactorId}/challenge`,
      {},
    );
    assert(recoveryChallenge.status === 200, `recovery challenge ${recoveryChallenge.status} ${recoveryChallenge.code}`);
    const recoveryVerify = await authJson(
      url,
      anonKey,
      enrolledSession.accessToken,
      'POST',
      `/factors/${recoveryFactorId}/verify`,
      { challenge_id: recoveryChallenge.body.id, code: totp(secret) },
    );
    assert(recoveryVerify.status === 200, `recovery verify ${recoveryVerify.status} ${recoveryVerify.code}`);
    const afterToken = recoveryVerify.body.access_token;
    const afterUser = await authJson(url, anonKey, afterToken, 'GET', '/user');
    const afterCode = assuranceFromTokenAndUser(afterToken, afterUser.body);
    assert(
      !needsAuthenticatorBeforePasswordChange(afterCode),
      `code should clear the password block, got ${afterCode.currentLevel} -> ${afterCode.nextLevel}`,
    );
    const accepted = await updatePassword(
      url,
      anonKey,
      afterToken,
      `${password}-new`,
    );
    assert(accepted.status === 200, `enrolled AAL2 password update status ${accepted.status} ${accepted.code}`);

    const plainLink = await admin.auth.admin.generateLink({
      type: 'recovery',
      email: plainEmail,
      options: { redirectTo: REDIRECT },
    });
    if (plainLink.error) throw plainLink.error;
    const plainSession = await sessionFromRecoveryLink(plainLink.data.properties.action_link);
    const plainUser = await authJson(url, anonKey, plainSession.accessToken, 'GET', '/user');
    const plainLevel = { data: assuranceFromTokenAndUser(plainSession.accessToken, plainUser.body) };
    assert(
      !needsAuthenticatorBeforePasswordChange(plainLevel.data),
      `admin without an authenticator should see the form, got ${plainLevel.data.currentLevel} -> ${plainLevel.data.nextLevel}`,
    );
    const plainUpdate = await updatePassword(url, anonKey, plainSession.accessToken, `${password}-plain`);
    assert(plainUpdate.status === 200, `plain password update status ${plainUpdate.status} ${plainUpdate.code}`);
    const plainFactors = await authJson(url, anonKey, plainSession.accessToken, 'GET', '/factors');
    const verifiedTotpCount = (plainFactors.body?.totp ?? []).filter((factor) => factor.status === 'verified').length;
    assert(verifiedTotpCount === 0, `unenrolled admin still has ${verifiedTotpCount} verified factor(s)`);
    assert(
      decideAdminMfaView({
        currentAal: 'aal1',
        verifiedTotpCount,
        isPasswordRecovery: true,
      }) === 'enroll',
      `unenrolled reset should enroll next, count ${verifiedTotpCount}`,
    );

    const aal1TableWrite = await fetch(`${url}/rest/v1/yards`, {
      method: 'POST',
      headers: {
        apikey: anonKey,
        Authorization: `Bearer ${plainSession.accessToken}`,
        'Content-Type': 'application/json',
        Prefer: 'return=minimal',
      },
      body: JSON.stringify({
        name: `aal1-reject-${stamp}`,
        lat: 0,
        lon: 0,
        radius_meters: 50,
      }),
    });
    assert(
      aal1TableWrite.status === 401 || aal1TableWrite.status === 403,
      `AAL1 yards insert should be rejected, got ${aal1TableWrite.status}`,
    );

    const aal1AdminCheck = await fetch(`${url}/rest/v1/rpc/is_admin`, {
      method: 'POST',
      headers: {
        apikey: anonKey,
        Authorization: `Bearer ${plainSession.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: '{}',
    });
    const aal1Admin = await aal1AdminCheck.json();
    assert(aal1AdminCheck.ok && aal1Admin === false, `AAL1 admin is_admin() should be false, got ${aal1Admin}`);
    const aal2AdminCheck = await fetch(`${url}/rest/v1/rpc/is_admin`, {
      method: 'POST',
      headers: {
        apikey: anonKey,
        Authorization: `Bearer ${afterToken}`,
        'Content-Type': 'application/json',
      },
      body: '{}',
    });
    const aal2Admin = await aal2AdminCheck.json();
    assert(aal2AdminCheck.ok && aal2Admin === true, `AAL2 admin is_admin() should be true, got ${aal2Admin}`);

    step = 'settings email';
    const settingsResponse = await fetch(`${url}/functions/v1/reset-admin-password`, {
      method: 'POST',
      headers: {
        apikey: anonKey,
        Authorization: `Bearer ${afterToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ email: plainEmail, clear_authenticator: true }),
    });
    const settingsBody = await settingsResponse.json();
    assert(settingsResponse.ok, `settings reset failed (${settingsResponse.status}) ${settingsBody.error || ''}`);
    assert(!settingsBody.recovery_link, 'recovery link must not be returned to the helper');
    assert(settingsBody.clear_authenticator === true, 'lost-phone flag was not applied');
    const mailpit = env.INBUCKET_URL || 'http://127.0.0.1:55324';
    const messages = await fetch(`${mailpit}/api/v1/search?query=${encodeURIComponent(`to:${plainEmail}`)}`);
    const inbox = await messages.json();
    const subjects = (inbox.messages || []).map((message) => message.Subject || message.subject || '');
    assert(subjects.some((subject) => /reset|password|recover/i.test(subject)), 'recovery email did not arrive');

    console.log('enrolled admin: code required, then password saved');
    console.log('admin without authenticator: password saved, next step is enrollment');
    console.log(`AAL1 reset-admin-password rejected: ${aal1Reset.status}`);
    console.log(`AAL1 lost-phone rejected: ${aal1LostPhone.status}`);
    console.log(`AAL1 create-admin rejected: ${aal1Create.status}`);
    console.log(`AAL1 yards insert rejected: ${aal1TableWrite.status}; is_admin()=${aal1Admin}`);
    console.log('settings reset emails the link and does not return it');
  } catch (error) {
    error.step = step;
    throw error;
  } finally {
    for (const id of created) {
      await admin.auth.admin.deleteUser(id);
    }
  }
}

main().catch((error) => {
  console.error(error.step ? `${error.step}: ${error.message}` : (error.stack || error.message || error));
  process.exit(1);
});
