/**
 * Read-only list of admin accounts with no verified authenticator.
 * Matches public.is_admin()'s source (app_metadata.is_admin) and also
 * flags user_roles.role = 'admin' when app metadata does not.
 *
 * Usage: node tools/list-unenrolled-admins.mjs
 * Local database via the running Supabase Postgres container.
 */
import { execFileSync } from 'node:child_process';

function psql(sql) {
  return execFileSync(
    'docker',
    ['exec', '-i', containers[0], 'psql', '-U', 'postgres', '-d', 'postgres', '-A', '-F', '\t', '-c', sql],
    { encoding: 'utf8' },
  );
}

const containers = execFileSync('docker', ['ps', '--format', '{{.Names}}'], { encoding: 'utf8' })
  .split('\n')
  .filter((name) => name.startsWith('supabase_db_'));
if (containers.length !== 1) {
  throw new Error(`Expected one local database container, found ${containers.join(', ') || 'none'}`);
}

const definition = psql("SELECT pg_get_functiondef('public.is_admin()'::regprocedure);");
console.log(definition.includes("->> 'aal'") && definition.includes("'aal2'")
  ? 'is_admin() requires aal2'
  : 'warning: local is_admin() does not require aal2');

const sql = `
SELECT
  u.email,
  coalesce(u.raw_app_meta_data->>'is_admin', 'false') = 'true' AS app_metadata_admin,
  EXISTS (
    SELECT 1 FROM public.user_roles r
    WHERE r.user_id = u.id AND r.role = 'admin'
  ) AS user_roles_admin,
  EXISTS (
    SELECT 1 FROM auth.mfa_factors f
    WHERE f.user_id = u.id
      AND f.status = 'verified'
      AND f.factor_type = 'totp'
  ) AS verified_totp
FROM auth.users u
WHERE coalesce(u.raw_app_meta_data->>'is_admin', 'false') = 'true'
   OR EXISTS (
     SELECT 1 FROM public.user_roles r
     WHERE r.user_id = u.id AND r.role = 'admin'
   )
ORDER BY u.email;
`;

const output = psql(sql);

const lines = output.split('\n').map((line) => line.trimEnd()).filter(Boolean);
const rows = lines.filter((line) => line.includes('@'));
let enrolled = 0;
let unenrolled = 0;
for (const line of rows) {
  const [email, appMeta, roleAdmin, verified] = line.split('\t');
  if (!email || email === 'email') continue;
  if (verified === 't' && appMeta === 't') enrolled += 1;
  if (verified === 't') continue;
  unenrolled += 1;
  const source = appMeta === 't' ? 'app_metadata' : 'user_roles only (not is_admin())';
  console.log(`${email}\t${source}${roleAdmin === 't' && appMeta !== 't' ? '' : ''}`);
}
console.log(`enrolled app_metadata admins: ${enrolled}`);
console.log(`unenrolled: ${unenrolled}`);
if (enrolled < 2) {
  console.log('warning: fewer than two enrolled admins. Enroll a second person before relying on lost-phone recovery.');
}
