'use client';

import type { SupabaseClient, User } from '@supabase/supabase-js';
import { useEffect, useState } from 'react';

import { stripOAuthError } from './oauth-redirect';
import { getSupabaseBrowserClient } from './supabaseBrowserClient';

interface SupabaseAuthUserState {
  user: User | null;
  /**
   * False until getSession() has settled. Gates that hide content must wait for
   * this, otherwise a signed-in reload flashes the signed-out state.
   */
  resolved: boolean;
  supabase: SupabaseClient | null;
}

/**
 * Minimal session reader for pages outside the chart terminal (scanner,
 * backtester). The chart page keeps its own richer session effect because it
 * also drives analytics events.
 */
export const useSupabaseAuthUser = (): SupabaseAuthUserState => {
  const [user, setUser] = useState<User | null>(null);
  const [resolved, setResolved] = useState(false);
  const supabase = getSupabaseBrowserClient();

  useEffect(() => {
    if (!supabase) {
      setResolved(true);
      return;
    }

    let active = true;

    void supabase.auth.getSession().then(({ data }) => {
      if (!active) return;
      // getSession() settles after auth-js has read the URL, and auth-js leaves a failed
      // OAuth redirect's error in it: a reload would read it again, and it keeps analytics
      // off. The root-layout guard runs this on every page a sign-in can return to.
      const cleanUrl = stripOAuthError(window.location.href);
      if (cleanUrl) window.history.replaceState(window.history.state, '', cleanUrl);
      setUser(data.session?.user ?? null);
      setResolved(true);
    });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, session) => {
      setUser(session?.user ?? null);
      setResolved(true);
    });

    return () => {
      active = false;
      subscription.unsubscribe();
    };
  }, [supabase]);

  return { user, resolved, supabase };
};
