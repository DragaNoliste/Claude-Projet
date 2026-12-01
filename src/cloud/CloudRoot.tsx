/**
 * Cloud version, under construction (migration phase 3): sign-in, access page, then the application on the
 * cloud storage. Pages that still need the local server are hidden (AuthState.cloud).
 */
import { useCallback, useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react';
import App from '../App';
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
import { CLOUD_ROLE_LABEL } from './roles';
import { changePassword, loadSession, manageUsers, signIn, signOut, type CloudSession } from './session';
import { createCloudStore } from './store';

type Phase = { kind: 'loading' } | { kind: 'login' } | { kind: 'in'; session: CloudSession } | { kind: 'app'; session: CloudSession; listen: () => () => void } | { kind: 'error'; message: string };

/** Points the application's storage to the cloud, for this signed-in person. */
function connectStorage({ account, membership }: CloudSession) {
  if (account.profile) localStorage.setItem('ipa-current-user', account.profile);
  localStorage.removeItem('ipa-mode');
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
  const figures = createCloudFigures(store, backend, { workspace: membership.workspace_id, role: account.role, space: account.profile });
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
    return { user, cloud: true, canEdit: user.canEdit, isAdmin: user.role === 'admin', isManager: user.role === 'admin' || user.role === 'manager', logout: onLogout };
  }, [session, onLogout]);

  // while the cloud version is being built, show what the database refuses instead of failing silently
  useEffect(() => {
    const failed = (e: PromiseRejectionEvent) => toast((e.reason as Error)?.message || 'Erreur inattendue.', 'error');
    window.addEventListener('unhandledrejection', failed);
    return () => window.removeEventListener('unhandledrejection', failed);
  }, []);

  return (
    <AuthContext.Provider value={ctx}>
      <App key={session.account.id} />
      <p className="pointer-events-none fixed bottom-2 right-2 z-50 rounded bg-sky-600 px-2 py-1 text-[11px] font-bold uppercase tracking-wider text-white shadow-lg">Cloud · essai</p>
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
              <p className="mt-0.5 text-xs text-steel">Version cloud · en préparation</p>
            </div>
          </div>
          {children}
        </div>
        <p className="border-t border-navy-800 px-7 py-3 text-center text-[11px] text-slate-500">Accès réservé · version d’essai</p>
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

  const check = useCallback(async () => {
    if (configError) return;
    try {
      const session = await loadSession();
      setPhase(session ? { kind: 'in', session } : { kind: 'login' });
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
        <Login onDone={() => void check()} />
      </Card>
    );
  if (phase.kind === 'error')
    return (
      <Card>
        <div className="space-y-4">
          <Alert>{phase.message}</Alert>
          {!configError && (
            <div className="flex gap-2">
              <Button variant="primary" onClick={() => void check()}>
                Réessayer
              </Button>
              <Button onClick={leave}>Se déconnecter</Button>
            </div>
          )}
        </div>
      </Card>
    );

  if (phase.kind === 'app') return <CloudApp session={phase.session} listen={phase.listen} onLogout={leave} />;

  const { account, membership, workspace, spaces } = phase.session;
  const open = () => {
    const listen = connectStorage(phase.session);
    setPhase({ kind: 'app', session: phase.session, listen });
  };
  const rows: [string, string][] = [
    ['Compte', account.name],
    ['Espace de travail', workspace],
    ['Rôle', CLOUD_ROLE_LABEL[membership.role]],
    ['Modification', account.canEdit ? 'Autorisée' : 'Lecture seule'],
    ['Coûts et historique', membership.role === 'admin' || membership.sees_costs ? 'Visibles' : 'Masqués'],
    ['Espaces visibles', spaces.map((s) => s.name).join(', ') || 'aucun'],
  ];
  return (
    <Card>
      <div className="space-y-4">
        <h1 className="text-lg font-bold text-white">Connexion réussie</h1>
        <dl className="divide-y divide-navy-800 rounded-md border border-navy-700 text-sm">
          {rows.map(([label, value]) => (
            <div key={label} className="flex justify-between gap-4 px-3 py-2">
              <dt className="text-slate-400">{label}</dt>
              <dd className="text-right font-medium text-white">{value}</dd>
            </div>
          ))}
        </dl>
        <p className="text-sm text-slate-400">Version d’essai : continuez à saisir votre travail dans l’application locale jusqu’à la bascule.</p>
        <Button variant="primary" onClick={open} className="h-10 w-full justify-center text-sm">
          Ouvrir l’application (essai)
        </Button>
        <Button onClick={leave} className="h-10 w-full justify-center text-sm">
          Se déconnecter
        </Button>
      </div>
    </Card>
  );
}
