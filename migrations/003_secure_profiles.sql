-- =====================================================================
-- VisionGuard AI - 003: lock down Supabase profiles (privilege escalation fix)
--
-- Run ONCE in the Supabase dashboard: SQL Editor -> New query -> paste -> Run.
-- Safe to re-run.
--
-- Problems fixed:
--   1. Sign-up copied `role` from client-supplied metadata, so anyone could
--      register as role=admin (only status was forced to 'inactive').
--   2. "Users can update own profile" had no column limits, so any signed-in
--      user (even one awaiting approval) could set their own status='active'
--      and role='admin' with the public anon key.
--   3. Accounts awaiting approval could read every profile (names, emails).
--
-- After this:
--   * New accounts are always role=viewer, status=inactive.
--   * Only an active admin can change anyone's role or status.
--   * Users can still edit their own name/avatar.
--   * Admins can edit any profile (the dashboard Users page needs this).
--   * Only active users can list other profiles; everyone can read their own.
-- =====================================================================

-- 1. Sign-up: ignore client-supplied role/status ------------------------
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.profiles (id, email, name, role, status)
  VALUES (
    new.id,
    new.email,
    COALESCE(NULLIF(trim(new.raw_user_meta_data->>'name'), ''), split_part(new.email, '@', 1)),
    'viewer',
    'inactive'
  );
  RETURN new;
END;
$$;

-- 2. Helpers (SECURITY DEFINER so they can read profiles without RLS recursion)
CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = auth.uid() AND role = 'admin' AND status = 'active'
  );
$$;

CREATE OR REPLACE FUNCTION public.is_active_user()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = auth.uid() AND status = 'active'
  );
$$;

REVOKE ALL ON FUNCTION public.is_admin() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_active_user() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.is_admin() TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_active_user() TO authenticated;

-- 3. Only admins may change role, status or id ---------------------------
-- (auth.uid() IS NULL means the SQL editor / service role: allowed.)
CREATE OR REPLACE FUNCTION public.protect_profile_privileges()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NOT NULL
     AND NOT public.is_admin()
     AND (NEW.role IS DISTINCT FROM OLD.role
          OR NEW.status IS DISTINCT FROM OLD.status
          OR NEW.id IS DISTINCT FROM OLD.id) THEN
    RAISE EXCEPTION 'Only an administrator can change role or status'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS protect_profile_privileges ON public.profiles;
CREATE TRIGGER protect_profile_privileges
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.protect_profile_privileges();

-- 4. Row level security policies -----------------------------------------
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Profiles are viewable by authenticated users" ON public.profiles;
DROP POLICY IF EXISTS "Users can view own or active users can view all" ON public.profiles;
CREATE POLICY "Users can view own or active users can view all"
  ON public.profiles FOR SELECT
  TO authenticated
  USING (auth.uid() = id OR public.is_active_user());

DROP POLICY IF EXISTS "Users can update own profile" ON public.profiles;
CREATE POLICY "Users can update own profile"
  ON public.profiles FOR UPDATE
  TO authenticated
  USING (auth.uid() = id)
  WITH CHECK (auth.uid() = id);

DROP POLICY IF EXISTS "Admins can update any profile" ON public.profiles;
CREATE POLICY "Admins can update any profile"
  ON public.profiles FOR UPDATE
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- No INSERT/DELETE policies: rows are created only by the sign-up trigger.

-- 5. Check: anyone who became admin/active without approval? ----------------
-- Review this list after running; demote anything unexpected with e.g.
--   UPDATE public.profiles SET role = 'viewer', status = 'inactive' WHERE email = '...';
SELECT id, email, name, role, status FROM public.profiles ORDER BY role, email;
