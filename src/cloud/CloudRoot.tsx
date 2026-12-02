/**
 * Online version: sign-in, then the application on the cloud storage. What only exists with the local server is
 * hidden or adapted (AuthState.cloud).
 */
import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import App from '../App';
import { SitePage } from '../features/progress/SitePage';
import { AuthContext, setAccountsApi, setPasswordChange, type AuthState } from '../features/account/auth';
import { createCloudAccounts } from './accounts';
import { setPerformanceSource } from '../features/performance/api';
import { setTanksApi } from '../features/tanks/api';
import { setHistoryApi } from '../features/account/historyApi';
import { emitLive, setLiveConnected } from '../shared/live';
import { createCloudFigures } from './figures';
import { createCloudHistory } from './history';
import { createEcho, LIVE_TABLES } from './live';
import type { Backend, Row } from './store';
import { BrandBand, BrandMark } from '../shared/Brand';
import { setCloudEngine, SESSION_LOST } from '../shared/db';
import { Button, Field, Icon, inputCls, toast } from '../shared/ui';
import { supabaseBackend } from './backend';
import { configError, supabase } from './client';
import { changePassword, loadSession, manageUsers, signIn, signOut, type CloudSession } from './session';
import { createCloudStore } from './store';

type Phase = { kind: 'loading' } | { kind: 'login' } | { kind: 'app'; session: CloudSession; listen: () => () => void } | { kind: 'error'; message: string };

/** Points the application's storage to the cloud, for this signed-in person. */
function connectStorage({ account, membership }: CloudSession, fresh: boolean) {
  // at sign-in, the account's space and the first page open; a reload keeps what was on screen
  if (account.profile && (fresh || !localStorage.getItem('ipa-current-user'))) localStorage.setItem('ipa-current-user', account.profile);
  if (fresh) localStorage.removeItem('ipa-mode');
  const echo = createEcho();
  const backend = echo.track(supabaseBackend(supabase!));
  const store = createCloudStore(backend, {
    workspace: membership.workspace_id,
    user: account.id,
    canWrite: account.canEdit,
    // a new image goes to the person's space, or to the space open on screen
    space: () => account.profile ?? localStorage.getItem('ipa-current-user'),
  });
  setCloudEngine(store);
  const figures = createCloudFigures(store, backend, { workspace: membership.workspace_id, role: account.role === 'site' ? 'user' : account.role, space: account.profile });
  setTanksApi(figures.tanks);
  setPerformanceSource(figures.performance);
  setHistoryApi(createCloudHistory(store, backend, { workspace: membership.workspace_id, user: account.id, name: account.name }));
  setPasswordChange((current, next) => changePassword(account.username, current, next));
  setAccountsApi(createCloudAccounts(manageUsers, membership.workspace_id));
  return () => startLiveUpdates(echo, backend, membership.workspace_id);
}

/** Listens to the changes made elsewhere; returns the function that stops listening. */
function startLiveUpdates(echo: ReturnType<typeof createEcho>, backend: Backend, workspace: string) {
  const names = new Map<string, Promise<string>>();
  const nameOf = (id: string) => {
    if (!names.has(id))
      names.set(
        id,
        backend.select('profiles', { eq: { id } }).then(
          (r) => String(r[0]?.full_name ?? ''),
          () => '',
        ),
      );
    return names.get(id)!;
  };
  const channel = supabase!.channel(`changes-${Math.random().toString(36).slice(2)}`);
  for (const table of LIVE_TABLES)
    channel.on('postgres_changes', { event: '*', schema: 'public', table }, (change) => {
      // a short wait: the answer to this tab's own save must have arrived to recognise it
      setTimeout(async () => {
        const e = echo.event({ table, eventType: change.eventType, new: change.new as Row, old: change.old as Row }, workspace);
        if (e) emitLive({ ...e, by: e.byId ? (await nameOf(e.byId)) || undefined : undefined });
      }, 900);
    });
  channel.subscribe((status) => setLiveConnected(status === 'SUBSCRIBED'));
  return () => {
    void supabase!.removeChannel(channel);
    setLiveConnected(false);
  };
}

function CloudApp({ session, listen, onLogout }: { session: CloudSession; listen: () => () => void; onLogout: () => void }) {
  useEffect(() => listen(), [listen]);
  const ctx = useMemo<AuthState>(() => {
    const user = session.account;
    return { user, cloud: true, canEdit: user.canEdit, canParts: user.role === 'admin', isAdmin: user.role === 'admin', isManager: user.role === 'admin' || user.role === 'manager', logout: onLogout };
  }, [session, onLogout]);

  // show what the database refuses (or a lost connection) instead of failing silently
  useEffect(() => {
    const failed = (e: PromiseRejectionEvent) => toast((e.reason as Error)?.message || 'Erreur inattendue.', 'error');
    window.addEventListener('unhandledrejection', failed);
    return () => window.removeEventListener('unhandledrejection', failed);
  }, []);

  return (
    <AuthContext.Provider value={ctx}>
      {session.account.role === 'site' ? <SitePage /> : <App key={session.account.id} />}
    </AuthContext.Provider>
  );
}

function Card({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-screen items-center justify-center p-4">
      <div className="w-full max-w-md overflow-hidden rounded-2xl border border-navy-700 bg-navy-900/90 shadow-2xl shadow-black/40 backdrop-blur">
        <BrandBand />
        <div className="p-7 sm:p-9">
          <div className="mb-7 flex items-center gap-3.5">
            <BrandMark className="h-12 w-12 rounded-lg shadow-lg" />
            <div className="leading-tight">
              <p className="text-[15px] font-extrabold uppercase tracking-[0.16em] text-white">Controle Production</p>
              <p className="mt-0.5 text-xs text-steel">Rapports d’avancement · Photos de chantier</p>
            </div>
          </div>
          {children}
        </div>
        <p className="border-t border-navy-800 px-7 py-3 text-center text-[11px] text-slate-500">Accès réservé</p>
      </div>
    </div>
  );
}

const Alert = ({ children }: { children: ReactNode }) => (
  <p role="alert" className="rounded-md border border-red-500/40 bg-red-950/60 px-3 py-2 text-sm text-red-200">
    {children}
  </p>
);

function Login({ onDone }: { onDone: () => void }) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [show, setShow] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      await signIn(email, password);
      onDone();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={(e) => void submit(e)} className="space-y-4">
      <div>
        <h1 className="text-lg font-bold text-white">Connexion</h1>
        <p className="mt-1 text-sm text-slate-400">Entrez l’e-mail et le mot de passe de votre compte.</p>
      </div>
      <Field label="E-mail" htmlFor="cl-mail">
        <input id="cl-mail" type="email" className={inputCls} autoComplete="username" autoFocus required value={email} onChange={(e) => setEmail(e.target.value)} />
      </Field>
      <Field label="Mot de passe" htmlFor="cl-pass">
        <div className="relative">
          <input id="cl-pass" type={show ? 'text' : 'password'} className={`${inputCls} pr-10`} autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
          <button
            type="button"
            onClick={() => setShow((s) => !s)}
            className="absolute inset-y-0 right-0 flex w-10 items-center justify-center text-slate-400 hover:text-white"
            aria-label={show ? 'Masquer le mot de passe' : 'Afficher le mot de passe'}
          >
            <Icon name={show ? 'eyeOff' : 'eye'} />
          </button>
        </div>
      </Field>
      {error && <Alert>{error}</Alert>}
      <Button type="submit" variant="primary" icon="lock" disabled={busy} className="h-10 w-full justify-center text-sm">
        {busy ? 'Patientez…' : 'Se connecter'}
      </Button>
    </form>
  );
}

export function CloudRoot() {
  const [phase, setPhase] = useState<Phase>(configError ? { kind: 'error', message: configError } : { kind: 'loading' });

  /** `fresh`: the person has just typed their password */
  const check = useCallback(async (fresh = false) => {
    if (configError) return;
    try {
      const session = await loadSession();
      setPhase(session ? { kind: 'app', session, listen: connectStorage(session, fresh) } : { kind: 'login' });
    } catch (e) {
      setPhase({ kind: 'error', message: (e as Error).message });
    }
  }, []);

  useEffect(() => {
    void check();
  }, [check]);

  const leave = useCallback(() => {
    // reload: nothing read for this person stays in the page
    void signOut().finally(() => location.reload());
  }, []);

  useEffect(() => {
    const lost = () => {
      toast('Session terminée : reconnectez-vous.', 'error');
      leave();
    };
    window.addEventListener(SESSION_LOST, lost);
    return () => window.removeEventListener(SESSION_LOST, lost);
  }, [leave]);

  if (phase.kind === 'loading')
    return (
      <div className="flex h-screen flex-col items-center justify-center gap-3 text-sm text-slate-400">
        <BrandMark className="h-12 w-12 animate-pulse rounded-lg" />
        Chargement…
      </div>
    );
  if (phase.kind === 'login')
    return (
      <Card>
        <Login onDone={() => void check(true)} />
      </Card>
    );
  if (phase.kind === 'error')
    return (
      <Card>
        <div className="space-y-4">
          <Alert>{phase.message}</Alert>
          {!configError && (
            <div className="flex gap-2">
              <Button variant="primary" onClick={() => void check(true)}>
                Réessayer
              </Button>
              <Button onClick={leave}>Se déconnecter</Button>
            </div>
          )}
        </div>
      </Card>
    );

  return <CloudApp session={phase.session} listen={phase.listen} onLogout={leave} />;
}
