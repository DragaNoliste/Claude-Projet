import { useCallback, useEffect, useMemo, useState } from 'react';
import App from './App';
import { AuthContext, authApi, type Account, type AuthState, type AuthStatus } from './features/account/auth';
import { SESSION_LOST, setWriteAccess, storageInfo } from './shared/db';
import { LoginScreen } from './features/account/LoginScreen';
import { BrandMark } from './shared/Brand';
import { toast, Toaster } from './shared/ui';
import { startLive, stopLive } from './shared/live';
import { SitePage } from './features/progress/SitePage';

type Phase = { kind: 'loading' } | { kind: 'local' } | { kind: 'login'; status: AuthStatus } | { kind: 'app'; user: Account };

/** Signs the person in (server mode) before showing the application. */
export function Root() {
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });

  const enter = useCallback(async (user: Account, fresh: boolean) => {
    setWriteAccess(user.canEdit);
    // The data space of the account opens at login (each device can switch afterwards).
    if (fresh && user.profile) localStorage.setItem('ipa-current-user', user.profile);
    if (fresh) localStorage.removeItem('ipa-mode');
    await storageInfo(true); // figures are only given to signed-in accounts
    void startLive(); // changes made by the other people appear without reloading
    setPhase({ kind: 'app', user });
  }, []);

  const check = useCallback(async () => {
    const info = await storageInfo();
    if (info.mode !== 'sqlite' || !info.auth) return setPhase({ kind: 'local' }); // no server: single local user
    try {
      const status = await authApi.status();
      if (status.user) await enter(status.user, false);
      else setPhase({ kind: 'login', status });
    } catch {
      setPhase({ kind: 'login', status: { setupNeeded: false, setupAllowed: false, user: null } });
    }
  }, [enter]);

  useEffect(() => {
    void check();
  }, [check]);

  useEffect(() => {
    const lost = () => {
      toast('Session terminée : reconnectez-vous.', 'error');
      void check();
    };
    window.addEventListener(SESSION_LOST, lost);
    return () => window.removeEventListener(SESSION_LOST, lost);
  }, [check]);

  const user = phase.kind === 'app' ? phase.user : null;
  const ctx = useMemo<AuthState>(
    () =>
      user
        ? {
            user,
            canEdit: user.canEdit,
            canParts: user.role === 'admin' || !!user.canParts,
            isAdmin: user.role === 'admin',
            isManager: user.role === 'admin' || user.role === 'manager',
            logout: () => {
              stopLive();
              void authApi.logout().finally(() => location.reload());
            },
          }
        : { user: null, canEdit: true, canParts: true, isAdmin: true, isManager: true, logout: () => {} },
    [user],
  );

  if (phase.kind === 'loading')
    return (
      <div className="flex h-screen flex-col items-center justify-center gap-3 text-sm text-slate-400">
        <BrandMark className="h-12 w-12 animate-pulse rounded-lg" />
        Chargement…
      </div>
    );
  if (phase.kind === 'login')
    return (
      <>
        <LoginScreen setup={phase.status.setupNeeded} setupAllowed={phase.status.setupAllowed} onDone={(u) => void enter(u, true)} />
        <Toaster />
      </>
    );
  return (
    <AuthContext.Provider value={ctx}>
      {user?.role === 'site' ? <SitePage /> : <App key={user?.id ?? 'local'} />}
    </AuthContext.Provider>
  );
}
