import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import { Loader2, Shield, KeyRound } from 'lucide-react';
import { useAuth } from '@/contexts/SupabaseAuthContext';
import { supabase } from '@/lib/customSupabaseClient';
import {
  clearAdminPasswordResetReturn,
  needsAuthenticatorBeforePasswordChange,
  rememberAdminPasswordResetReturn,
} from '@/lib/adminMfa';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useToast } from '@/components/ui/use-toast';

export const AdminResetPassword = () => {
  const {
    user,
    loading: authLoading,
    updatePassword,
  } = useAuth();
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [assurance, setAssurance] = useState('loading');
  const [assuranceError, setAssuranceError] = useState('');
  const [assuranceAttempt, setAssuranceAttempt] = useState(0);
  const navigate = useNavigate();
  const { toast } = useToast();

  useEffect(() => {
    if (authLoading) return;
    if (!user) {
      toast({
        variant: 'destructive',
        title: 'Reset link expired',
        description: 'Request a new password reset from the admin login page.',
      });
      navigate('/admin-login', { replace: true });
    }
  }, [authLoading, user, navigate, toast]);

  useEffect(() => {
    if (authLoading || !user) return undefined;
    let cancelled = false;
    setAssurance('loading');
    setAssuranceError('');

    (async () => {
      const { error: userError } = await supabase.auth.getUser();
      if (cancelled) return;
      if (userError) {
        setAssurance('error');
        setAssuranceError(userError.message || 'Could not check authenticator status.');
        return;
      }

      const { data, error } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
      if (cancelled) return;
      if (error || !data) {
        setAssurance('error');
        setAssuranceError(error?.message || 'Could not check authenticator status.');
        return;
      }

      if (needsAuthenticatorBeforePasswordChange(data)) {
        rememberAdminPasswordResetReturn();
        navigate('/admin-mfa', {
          replace: true,
          state: { from: { pathname: '/admin-reset-password' } },
        });
        return;
      }

      setAssurance('ready');
    })();

    return () => {
      cancelled = true;
    };
  }, [authLoading, user, navigate, assuranceAttempt]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (password.length < 8) {
      toast({
        variant: 'destructive',
        title: 'Password too short',
        description: 'Use at least 8 characters.',
      });
      return;
    }
    if (password !== confirm) {
      toast({
        variant: 'destructive',
        title: 'Passwords do not match',
      });
      return;
    }

    setIsSubmitting(true);
    const { error } = await updatePassword(password);
    setIsSubmitting(false);
    if (error) {
      toast({
        variant: 'destructive',
        title: 'Could not update password',
        description: error.message,
      });
      return;
    }

    clearAdminPasswordResetReturn();
    toast({
      title: 'Password updated',
      description: 'Sign in with your new password. Authenticator is still required.',
    });
    navigate('/admin-mfa', { replace: true });
  };

  if (authLoading || !user || assurance === 'loading') {
    return (
      <div className="flex min-h-[calc(100vh-200px)] items-center justify-center">
        <Loader2 className="h-8 w-8 animate-spin text-yellow-400" />
      </div>
    );
  }

  if (assurance === 'error') {
    return (
      <div className="flex min-h-[calc(100vh-200px)] items-center justify-center px-4">
        <div className="w-full max-w-md space-y-4 rounded-2xl border border-white/20 bg-white/10 p-8 text-center">
          <p className="text-white">Could not check whether an authenticator code is required.</p>
          <p className="text-sm text-blue-200">{assuranceError}</p>
          <Button
            type="button"
            className="bg-yellow-500 text-black hover:bg-yellow-600"
            onClick={() => setAssuranceAttempt((attempt) => attempt + 1)}
          >
            Try again
          </Button>
        </div>
      </div>
    );
  }

  return (
    <motion.div
      initial={{ opacity: 0, y: 20 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.5 }}
      className="flex items-center justify-center min-h-[calc(100vh-200px)] px-4"
    >
      <div className="w-full max-w-md p-8 space-y-6 bg-white/10 backdrop-blur-lg rounded-2xl shadow-2xl border border-white/20">
        <div className="text-center space-y-2">
          <div className="flex justify-center">
            <div className="bg-yellow-500 p-3 rounded-full">
              <Shield className="h-8 w-8 text-black" />
            </div>
          </div>
          <h1 className="text-3xl font-bold text-yellow-400">Set a new admin password</h1>
          <p className="text-blue-200">Choose a password for {user?.email}</p>
        </div>

        <form className="space-y-4" onSubmit={handleSubmit}>
          <div className="space-y-2">
            <Label htmlFor="new-password" className="text-white">New password</Label>
            <Input
              id="new-password"
              type="password"
              autoComplete="new-password"
              required
              minLength={8}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="bg-white/10 text-white border-white/30 focus:ring-yellow-400"
              disabled={isSubmitting}
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="confirm-password" className="text-white">Confirm password</Label>
            <Input
              id="confirm-password"
              type="password"
              autoComplete="new-password"
              required
              minLength={8}
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              className="bg-white/10 text-white border-white/30 focus:ring-yellow-400"
              disabled={isSubmitting}
            />
          </div>
          <Button
            type="submit"
            className="w-full text-lg bg-yellow-500 hover:bg-yellow-600 text-black font-semibold"
            disabled={isSubmitting}
          >
            {isSubmitting ? (
              <Loader2 className="mr-2 h-5 w-5 animate-spin" />
            ) : (
              <KeyRound className="mr-2 h-5 w-5" />
            )}
            Save password
          </Button>
        </form>
      </div>
    </motion.div>
  );
};

export default AdminResetPassword;
