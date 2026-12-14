/**
 * Read-only list of admin accounts with no verified authenticator.
 * Uses app_metadata.is_admin only (same as public.is_admin() and the admin app).
 *
 * Local:  node tools/list-unenrolled-admins.mjs
 * Hosted: node tools/list-unenrolled-admins.mjs --hosted
 *
 * Behavioral AAL2 check for is_admin() lives in tools/test-admin-reset-aal.mjs
 * (AAL1 token must return false; AAL2 token must return true).
 */
import { queryAdminSql, truthy, wantsHosted } from './adminAuditSql.mjs';

const SQL = `
SELECT
  coalesce(u.email, u.id::text) AS account,
  EXISTS (
    SELECT 1 FROM auth.mfa_factors f
    WHERE f.user_id = u.id
      AND f.status = 'verified'
      AND f.factor_type = 'totp'
  ) AS verified_totp
FROM auth.users u
WHERE coalesce(u.raw_app_meta_data->>'is_admin', 'false') = 'true'
ORDER BY account;
`;

const hosted = wantsHosted();
const rows = await queryAdminSql(SQL, { hosted });
const label = hosted ? 'hosted' : 'local';
let enrolled = 0;
let unenrolled = 0;
for (const row of rows) {
  if (truthy(row.verified_totp)) {
    enrolled += 1;
    continue;
  }
  unenrolled += 1;
  console.log(`${row.account}\tneeds authenticator`);
}
console.log(`${label} enrolled app_metadata admins: ${enrolled}`);
console.log(`${label} unenrolled: ${unenrolled}`);
if (enrolled < 2) {
  console.log('warning: fewer than two enrolled admins. Enroll a second person before relying on lost-phone recovery.');
  process.exitCode = 1;
}
