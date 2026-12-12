import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '@/contexts/SupabaseAuthContext';
import { useToast } from '@/components/ui/use-toast';
import { ADMIN_IDLE_MS, isAdminIdle } from '@/lib/adminSessionPolicy';
import { isAdminHostname } from '@/utils/hostSplit';

/**
 * On the staff host, sign out after 30 minutes without activity.
 * The next login still requires the password and authenticator.
 */
export function AdminIdleLogout() {
  const { user, signOut } = useAuth();
  const navigate = useNavigate();
  const { toast } = useToast();

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    if (!isAdminHostname(window.location.hostname) || !user) return undefined;

    let lastActivityAt = Date.now();
    let timer;

    const arm = () => {
      clearTimeout(timer);
      const elapsed = Date.now() - lastActivityAt;
      const remaining = Math.max(ADMIN_IDLE_MS - elapsed, 0);
      timer = setTimeout(async () => {
        if (!isAdminIdle(lastActivityAt, Date.now())) {
          arm();
          return;
        }
        await signOut();
        toast({
          title: 'Signed out',
          description: 'The admin session ended after 30 minutes of inactivity. Sign in again with your password and authenticator.',
        });
        navigate('/admin-login', { replace: true });
      }, remaining);
    };

    const markActive = () => {
      lastActivityAt = Date.now();
      arm();
    };

    const events = ['pointerdown', 'keydown', 'scroll'];
    events.forEach((eventName) => window.addEventListener(eventName, markActive, { passive: true }));
    arm();

    return () => {
      clearTimeout(timer);
      events.forEach((eventName) => window.removeEventListener(eventName, markActive));
    };
  }, [user, signOut, navigate, toast]);

  return null;
}
