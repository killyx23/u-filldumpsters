# Admin account setup

## First admin (one-time)

The `create-admin` edge function requires an existing admin session. Bootstrap the **first** admin outside the app:

1. Supabase Dashboard → **Authentication** → **Users**
2. Select the user (or create one)
3. Edit **App Metadata** (raw JSON): `{ "is_admin": true }`
4. Save; user must sign out and back in for JWT to refresh

Alternatively use the service role from a trusted machine:

```bash
# Example: update via Admin API (replace USER_ID and keys)
curl -X PUT "https://<project-ref>.supabase.co/auth/v1/admin/users/<USER_ID>" \
  -H "apikey: <SERVICE_ROLE_KEY>" \
  -H "Authorization: Bearer <SERVICE_ROLE_KEY>" \
  -H "Content-Type: application/json" \
  -d '{"app_metadata":{"is_admin":true}}'
```

## Password reset

- Locked out: on `/admin-login`, enter the admin email and choose **Forgot password**. The recovery email opens `/admin-reset-password` on the staff host.
- Signed in: **Settings → Change my password**.
- Another admin: **Settings → Reset another admin password**. An admin who has already entered an authenticator code can email a 15-minute recovery link. The link is sent only to that admin and is not shown on screen. Their other sessions are signed out. Their authenticator stays in place unless **Lost phone** is checked.
- Lost phone: check **Lost phone** while you are with that admin. This removes their authenticator, signs out their sessions, and emails the reset link. After they set a password they must enroll an authenticator again. The locked-out admin is emailed, and every other admin (except the helper) is emailed that the authenticator was removed. Keep a second authenticator enrolled, and keep at least two admins enrolled, so one lost phone does not lock the company out. The Supabase Dashboard remains the break-glass path.

## Additional admins

Logged-in admins can invite others from **Admin Dashboard → Settings → Invite Admin**.

- Calls `create-admin` with the caller’s JWT
- Only creates **new** emails; rejects self, existing users, and non-admin callers
- Returns a one-time temporary password

## Production deploy checklist

Do these against the hosted Supabase project (`essesdjgtmralbkglpzw`). Do **not** run `supabase config push` (that can overwrite production Auth `site_url` with localhost).

### 1. Database migration

```bash
npx supabase db push --project-ref essesdjgtmralbkglpzw
```

Required for this work:

- `20260823023402_admin_mfa_require_aal2` — `public.is_admin()` requires JWT `aal2`
- `20261212160000_admin_security_events` — audit table + `revoke_user_sessions(uuid)`

Confirm with `npx supabase migration list --project-ref essesdjgtmralbkglpzw`.

### 2. Edge Function secrets (Supabase, not Vercel)

`SITE_URL` and `ADMIN_PASSWORD_RESET_URL` are **Supabase Edge Function secrets**. They are not Vercel env vars.

Dashboard: **Project Settings → Edge Functions → Secrets**

```bash
npx supabase secrets set \
  SITE_URL=https://u-filldumpsters.com \
  ADMIN_PASSWORD_RESET_URL=https://admin.u-filldumpsters.com/admin-reset-password \
  --project-ref essesdjgtmralbkglpzw

npx supabase secrets list --project-ref essesdjgtmralbkglpzw
```

| Secret | Production value | Used for |
|---|---|---|
| `SITE_URL` | `https://u-filldumpsters.com` | Customer links in emails / SMS from edge functions |
| `ADMIN_PASSWORD_RESET_URL` | `https://admin.u-filldumpsters.com/admin-reset-password` | Recovery `redirect_to` from `reset-admin-password` |

Local only in `supabase/functions/.env` (never put production URLs there):

```env
SITE_URL=http://127.0.0.1:3000
ADMIN_PASSWORD_RESET_URL=http://admin.localhost:3000/admin-reset-password
```

### 3. Auth redirect allow-list (Supabase Dashboard)

**Authentication → URL configuration**

- Site URL: `https://u-filldumpsters.com`
- Additional redirect URLs must include exact: `https://admin.u-filldumpsters.com/admin-reset-password`

If that URL is missing, recovery links fall back to the customer site.

### 4. Deploy edge functions

```bash
npx supabase functions deploy \
  reset-admin-password \
  create-admin \
  delete-booking \
  notify-hpp-claim \
  phone-order-admin \
  verify-admin-override \
  sync-gps-trackers \
  --project-ref essesdjgtmralbkglpzw
```

### 5. Frontend (Vercel)

The Vite app does **not** need `SITE_URL` on Vercel for admin recovery. Host routing uses the hostname (`u-filldumpsters.com` vs `admin.u-filldumpsters.com`).

Vercel → **Settings → Domains**: both hosts must point at this project. Merge/push `main` so Vercel rebuilds the admin reset + Settings UI.

Optional Vercel env (frontend only): `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, and `VITE_ADMIN_ORIGIN` only if the admin origin is non-standard.

### 6. After deploy smoke check

1. Sign in on `https://admin.u-filldumpsters.com` and complete authenticator.
2. Settings → Reset another admin → target gets email; helper does not see a link.
3. Recovery link lands on `https://admin.u-filldumpsters.com/admin-reset-password` (not the public site).

## Security notes

- Admin flag is read from `app_metadata.is_admin` only (not `user_metadata` or `user_roles`)
- Before deploy, run `node tools/audit-admin-source-drift.mjs` and `node tools/audit-admin-source-drift.mjs --hosted`. Anyone with `user_roles` admin only must get `app_metadata.is_admin` in Supabase Dashboard first.
- `public.is_admin()` also requires the session authenticator level `aal2`. Prove it with `node tools/test-admin-reset-aal.mjs` (local).
- List admins who still need an authenticator with `node tools/list-unenrolled-admins.mjs` and `node tools/list-unenrolled-admins.mjs --hosted`. Enroll them in person. Do not enroll them through a recovery link. Keep at least two enrolled admins on hosted.
- Apply migrations `20260526120000_is_admin_use_app_metadata.sql`, `20260823023402_admin_mfa_require_aal2.sql`, and `20261212160000_admin_security_events.sql` if they are not already on the hosted database
