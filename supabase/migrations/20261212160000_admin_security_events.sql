-- Audit rows for admin password-reset and lost-phone actions.
-- Inserts come from the service role. Admins can read the log only at AAL2.

CREATE TABLE IF NOT EXISTS public.admin_security_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  action text NOT NULL,
  actor_id uuid,
  target_id uuid,
  target_email text,
  factors_removed integer NOT NULL DEFAULT 0,
  notice_emailed boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.admin_security_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS admin_security_events_select ON public.admin_security_events;
CREATE POLICY admin_security_events_select
  ON public.admin_security_events
  FOR SELECT
  TO authenticated
  USING (public.is_admin());

-- GoTrue on this project has no admin logout route. Deleting the session
-- invalidates that admin's access tokens on the next Auth check.
CREATE OR REPLACE FUNCTION public.revoke_user_sessions(target uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  DELETE FROM auth.sessions WHERE user_id = target;
END;
$$;

REVOKE ALL ON FUNCTION public.revoke_user_sessions(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.revoke_user_sessions(uuid) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.revoke_user_sessions(uuid) TO service_role;
