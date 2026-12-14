/**
 * Report users where app_metadata.is_admin and user_roles disagree.
 * Admin access uses app_metadata.is_admin only; user_roles.admin is legacy.
 *
 * Local:  node tools/audit-admin-source-drift.mjs
 * Hosted: node tools/audit-admin-source-drift.mjs --hosted
 */
import { queryAdminSql, truthy, wantsHosted } from './adminAuditSql.mjs';

const DRIFT_SQL = `
SELECT
  coalesce(u.email, u.id::text) AS account,
  u.id::text AS user_id,
  coalesce(u.raw_app_meta_data->>'is_admin', 'false') = 'true' AS app_metadata_admin,
  EXISTS (
    SELECT 1 FROM public.user_roles r
    WHERE r.user_id = u.id AND r.role = 'admin'
  ) AS user_roles_admin,
  CASE
    WHEN coalesce(u.raw_app_meta_data->>'is_admin', 'false') = 'true'
      AND EXISTS (SELECT 1 FROM public.user_roles r WHERE r.user_id = u.id AND r.role = 'admin')
      THEN 'aligned'
    WHEN coalesce(u.raw_app_meta_data->>'is_admin', 'false') = 'true'
      AND NOT EXISTS (SELECT 1 FROM public.user_roles r WHERE r.user_id = u.id AND r.role = 'admin')
      THEN 'app_metadata_only'
    WHEN coalesce(u.raw_app_meta_data->>'is_admin', 'false') <> 'true'
      AND EXISTS (SELECT 1 FROM public.user_roles r WHERE r.user_id = u.id AND r.role = 'admin')
      THEN 'user_roles_only_LOSES_UI_ACCESS'
    ELSE 'none'
  END AS drift_status
FROM auth.users u
WHERE coalesce(u.raw_app_meta_data->>'is_admin', 'false') = 'true'
   OR EXISTS (
     SELECT 1 FROM public.user_roles r
     WHERE r.user_id = u.id AND r.role = 'admin'
   )
ORDER BY drift_status, account;
`;

const hosted = wantsHosted();
const rows = await queryAdminSql(DRIFT_SQL, { hosted });
const label = hosted ? 'hosted' : 'local';
console.log(`${label} admin drift audit (${rows.length} row(s))`);
let loses = 0;
for (const row of rows) {
  const status = row.drift_status;
  if (status === 'user_roles_only_LOSES_UI_ACCESS') loses += 1;
  console.log(
    `${status}\t${row.account}\tapp_metadata=${truthy(row.app_metadata_admin)}\tuser_roles=${truthy(row.user_roles_admin)}`,
  );
}
if (rows.length === 0) {
  console.log('No admin rows in app_metadata or user_roles.');
}
if (loses > 0) {
  console.log(`\n${loses} user(s) would lose admin UI access. Set app_metadata.is_admin before deploying the client change.`);
  process.exit(1);
}
console.log('\nNo user_roles-only admins. Safe to use app_metadata as the only client source.');
