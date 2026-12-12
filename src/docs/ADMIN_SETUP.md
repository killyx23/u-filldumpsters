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
- Lost phone: check **Lost phone** while you are with that admin. This removes their authenticator, signs out their sessions, and emails the reset link. After they set a password they must enroll an authenticator again. Keep a second authenticator enrolled, and keep at least two admins enrolled, so one lost phone does not lock the company out. The Supabase Dashboard remains the break-glass path.

## Additional admins

Logged-in admins can invite others from **Admin Dashboard → Settings → Invite Admin**.

- Calls `create-admin` with the caller’s JWT
- Only creates **new** emails; rejects self, existing users, and non-admin callers
- Returns a one-time temporary password

## Deploy

```bash
supabase functions deploy create-admin
```

Remove the old public function from the hosted project:

```bash
supabase functions delete create-first-admin
```

Or delete **create-first-admin** in Supabase Dashboard → Edge Functions.

## Security notes

- Admin flag is read from `app_metadata.is_admin` only (not `user_metadata`)
- `public.is_admin()` also requires the session authenticator level `aal2`
- List admins who still need an authenticator with `node tools/list-unenrolled-admins.mjs` and enroll them in person. Do not enroll them through a recovery link.
- Apply migrations `20260526120000_is_admin_use_app_metadata.sql` and `20260823023402_admin_mfa_require_aal2.sql` if they are not already on the hosted database
