import { useState, type FormEvent } from 'react';
import { authApi, type Account } from './auth';
import { BrandBand, BrandMark } from '../../shared/Brand';
import { Button, Field, Icon, inputCls } from '../../shared/ui';

/** Login page — or, on the very first start, creation of the administrator account. */
export function LoginScreen({ setup, setupAllowed, onDone }: { setup: boolean; setupAllowed: boolean; onDone: (u: Account) => void }) {
  const [username, setUsername] = useState('');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [show, setShow] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    if (setup && password !== confirm) return setError('Les deux mots de passe sont différents.');
    setBusy(true);
    try {
      const r = setup ? await authApi.setup(username, name, password, null) : await authApi.login(username, password);
      onDone(r.user);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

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

          {setup && !setupAllowed ? (
            <div className="space-y-2 text-sm text-slate-300">
              <p className="font-semibold text-white">Application pas encore configurée</p>
              <p>Le compte administrateur doit être créé sur le PC qui héberge l’application, à l’adresse http://localhost:5173.</p>
            </div>
          ) : (
            <form onSubmit={(e) => void submit(e)} className="space-y-4">
              <div>
                <h1 className="text-lg font-bold text-white">{setup ? 'Créer le compte administrateur' : 'Connexion'}</h1>
                <p className="mt-1 text-sm text-slate-400">
                  {setup ? 'Premier démarrage : ce compte gère les accès de tous les utilisateurs.' : 'Entrez l’identifiant et le mot de passe donnés par votre administrateur.'}
                </p>
              </div>
              <Field label="Identifiant" htmlFor="lg-user">
                <input
                  id="lg-user"
                  className={inputCls}
                  autoComplete="username"
                  autoFocus
                  required
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder={setup ? 'ex. khalid' : ''}
                />
              </Field>
              {setup && (
                <Field label="Nom affiché" htmlFor="lg-name">
                  <input id="lg-name" className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="ex. KHALID" />
                </Field>
              )}
              <Field label="Mot de passe" htmlFor="lg-pass" hint={setup ? '6 caractères minimum.' : undefined}>
                <div className="relative">
                  <input
                    id="lg-pass"
                    type={show ? 'text' : 'password'}
                    className={`${inputCls} pr-10`}
                    autoComplete={setup ? 'new-password' : 'current-password'}
                    required
                    minLength={setup ? 6 : undefined}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                  />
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
              {setup && (
                <Field label="Confirmer le mot de passe" htmlFor="lg-pass2">
                  <input id="lg-pass2" type={show ? 'text' : 'password'} className={inputCls} autoComplete="new-password" required value={confirm} onChange={(e) => setConfirm(e.target.value)} />
                </Field>
              )}
              {error && (
                <p role="alert" className="rounded-md border border-red-500/40 bg-red-950/60 px-3 py-2 text-sm text-red-200">
                  {error}
                </p>
              )}
              <Button type="submit" variant="primary" icon={setup ? 'shield' : 'lock'} disabled={busy} className="h-10 w-full justify-center text-sm">
                {busy ? 'Patientez…' : setup ? 'Créer le compte et entrer' : 'Se connecter'}
              </Button>
            </form>
          )}
        </div>
        <p className="border-t border-navy-800 px-7 py-3 text-center text-[11px] text-slate-500">Accès réservé · réseau local uniquement</p>
      </div>
    </div>
  );
}
