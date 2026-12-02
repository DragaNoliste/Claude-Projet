import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { authApi, ROLE_LABEL, useAuth, type Account, type Role } from './auth';
import type { UsersStore } from '../spaces/useUsers';
import { Button, Field, Icon, inputCls, Modal, toast, Toggle } from '../../shared/ui';
import { BackupsPanel, HistoryPanel } from './HistoryPanel';

const ROLE_HELP: Record<Role, string> = {
  admin: 'Tous les droits, gère les comptes et les accès.',
  manager: 'Voit tous les espaces de données (KHALID, NAJIB… et ceux ajoutés plus tard) et la vue d’ensemble de l’avancement.',
  user: 'Voit uniquement son espace de données (si un espace lui est attribué) et l’avancement.',
  site: 'Personnel du chantier : ne voit ni les rapports ni le tableau de bord. Choisit un projet, voit ses pièces et leur avancement, et remplit seulement réception, pose et blocage.',
};

/** Random password the administrator hands over (the user can change it afterwards). */
function generatePassword() {
  const chars = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const v = crypto.getRandomValues(new Uint32Array(10));
  return Array.from(v, (n) => chars[n % chars.length]).join('');
}

const when = (t: number | null) => (t ? new Date(t).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' }) : 'jamais');

function RoleBadge({ role }: { role: Role }) {
  const cls = role === 'admin' ? 'border-accent/50 bg-accent/15 text-accent' : role === 'manager' ? 'border-sky-400/40 bg-sky-400/10 text-sky-200' : role === 'site' ? 'border-emerald-400/40 bg-emerald-400/10 text-emerald-200' : 'border-navy-600 bg-navy-800 text-slate-300';
  return <span className={`inline-flex rounded border px-1.5 py-0.5 text-[10.5px] font-bold uppercase tracking-wider ${cls}`}>{ROLE_LABEL[role]}</span>;
}

// ------------------------------------------------------------------ New account
function NewAccount({ users, onCreated }: { users: UsersStore; onCreated: () => void }) {
  const { cloud } = useAuth(); // cloud version: people sign in with their e-mail address
  const empty = { name: '', username: '', password: generatePassword(), role: 'user' as Role, canEdit: false, canParts: false, profile: users.users[0]?.id ?? '' };
  const [f, setF] = useState(empty);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const a = await authApi.create({ ...f, profile: f.profile || null });
      toast(`Compte « ${a.username} » créé. Communiquez-lui son mot de passe.`, 'success');
      setF({ ...empty, password: generatePassword() });
      onCreated();
    } catch (err) {
      toast((err as Error).message, 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={(e) => void submit(e)} className="rounded-lg border border-navy-700 bg-navy-900/80 p-4">
      <h3 className="mb-3 flex items-center gap-2 text-xs font-bold uppercase tracking-[0.12em]">
        <Icon name="plus" className="h-4 w-4 text-accent" /> Nouveau compte
      </h3>
      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        <Field label="Nom affiché" htmlFor="na-name">
          <input id="na-name" className={inputCls} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="ex. NAJIB" />
        </Field>
        <Field label={cloud ? 'E-mail de connexion' : 'Identifiant de connexion'} htmlFor="na-user">
          <input
            id="na-user"
            type={cloud ? 'email' : 'text'}
            className={inputCls}
            required
            autoComplete="off"
            value={f.username}
            onChange={(e) => setF({ ...f, username: e.target.value.trim() })}
            placeholder={cloud ? 'ex. najib@societe.ma' : 'ex. najib'}
          />
        </Field>
        <Field label="Mot de passe initial" htmlFor="na-pass" hint="Généré automatiquement ; modifiable.">
          <div className="flex gap-1">
            <input id="na-pass" className={`${inputCls} font-mono`} required minLength={8} autoComplete="new-password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} />
            <Button type="button" variant="secondary" icon="refresh" aria-label="Générer un autre mot de passe" onClick={() => setF({ ...f, password: generatePassword() })} />
          </div>
        </Field>
        <Field label="Rôle" htmlFor="na-role" hint={ROLE_HELP[f.role]}>
          <select id="na-role" className={inputCls} value={f.role} onChange={(e) => setF({ ...f, role: e.target.value as Role })}>
            <option value="user">Utilisateur</option>
            <option value="manager">Manager</option>
            <option value="site">Chantier</option>
            <option value="admin">Administrateur</option>
          </select>
        </Field>
        <Field label="Espace de données ouvert à la connexion" htmlFor="na-profile">
          <select id="na-profile" className={inputCls} value={f.profile} onChange={(e) => setF({ ...f, profile: e.target.value })}>
            <option value="">— aucun : choix à la connexion —</option>
            {users.users.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
          </select>
        </Field>
        <div className="flex items-end">
          <div className="w-full rounded-md border border-navy-700 px-3">
            <Toggle label="Peut ajouter / modifier" checked={f.role === 'admin' || f.role === 'site' || f.canEdit} onChange={(canEdit) => setF({ ...f, canEdit })} />
            {f.role !== 'admin' && f.role !== 'site' && <Toggle label="Peut gérer les pièces (créer, modifier, supprimer)" checked={f.canEdit && f.canParts} onChange={(canParts) => setF({ ...f, canParts, canEdit: canParts || f.canEdit })} />}
          </div>
        </div>
      </div>
      <div className="mt-3 flex justify-end">
        <Button type="submit" variant="primary" icon="check" disabled={busy}>
          Créer le compte
        </Button>
      </div>
    </form>
  );
}

// ------------------------------------------------------------------ Page
export function AdminPage({ users }: { users: UsersStore }) {
  const auth = useAuth();
  const [list, setList] = useState<Account[] | null>(null);
  const [reset, setReset] = useState<{ acc: Account; password: string } | null>(null);

  const load = useCallback(() => {
    authApi
      .list()
      .then(setList)
      .catch((e: Error) => toast(e.message, 'error'));
  }, []);
  useEffect(load, [load]);

  const save = async (a: Account, patch: Partial<Account> & { password?: string }) => {
    try {
      const n = await authApi.update(a.id, { name: a.name, role: a.role, canEdit: a.canEdit, canParts: a.canParts, profile: a.profile, active: a.active, ...patch });
      setList((l) => l?.map((x) => (x.id === n.id ? n : x)) ?? null);
      return true;
    } catch (e) {
      toast((e as Error).message, 'error');
      return false;
    }
  };

  const profileName = (id: string | null) => users.users.find((u) => u.id === id)?.name;
  const stats = list && { total: list.length, active: list.filter((a) => a.active).length, edit: list.filter((a) => a.canEdit && a.active).length };

  return (
    <div className="mx-auto w-full max-w-[1400px] space-y-4 p-3 sm:p-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="flex items-center gap-2 text-lg font-bold text-white">
            <Icon name="shield" className="h-5 w-5 text-accent" /> Administration des accès
          </h2>
          <p className="mt-0.5 text-sm text-slate-400">Créez un compte par personne. Par défaut un compte est en lecture seule : activez « Modification » pour lui permettre d’ajouter ou modifier.</p>
        </div>
        {stats && (
          <div className="flex gap-2 text-center">
            {(
              [
                ['Comptes', stats.total],
                ['Actifs', stats.active],
                ['Avec modification', stats.edit],
              ] as const
            ).map(([l, v]) => (
              <div key={l} className="rounded-lg border border-navy-700 bg-navy-900/80 px-4 py-2">
                <p className="text-xl font-bold text-white">{v}</p>
                <p className="text-[10.5px] uppercase tracking-wider text-steel">{l}</p>
              </div>
            ))}
          </div>
        )}
      </div>

      <NewAccount users={users} onCreated={load} />

      <div className="overflow-x-auto rounded-lg border border-navy-700 bg-navy-900/80">
        <table className="w-full min-w-[900px] text-sm">
          <thead className="bg-navy-850 text-[10.5px] uppercase tracking-wider text-steel">
            <tr>
              <th className="px-3 py-2 text-left">Utilisateur</th>
              <th className="px-3 py-2 text-left">Rôle</th>
              <th className="px-3 py-2 text-center">Modification</th>
              <th className="px-3 py-2 text-center">Gérer les pièces</th>
              <th className="px-3 py-2 text-left">Espace de données</th>
              <th className="px-3 py-2 text-center">Actif</th>
              <th className="px-3 py-2 text-left">Dernière connexion</th>
              <th className="px-3 py-2 text-right">Actions</th>
            </tr>
          </thead>
          <tbody>
            {!list && (
              <tr>
                <td colSpan={8} className="px-3 py-6 text-center text-slate-400">
                  Chargement…
                </td>
              </tr>
            )}
            {list?.map((a) => {
              const me = a.id === auth.user?.id;
              return (
                <tr key={a.id} className={`border-t border-navy-800 ${a.active ? '' : 'opacity-55'}`}>
                  <td className="px-3 py-2">
                    <p className="font-semibold text-white">
                      {a.name} {me && <span className="ml-1 text-[11px] font-normal text-accent">(vous)</span>}
                    </p>
                    <p className="text-xs text-slate-400">{a.username}</p>
                  </td>
                  <td className="px-3 py-2">
                    <div className="flex items-center gap-2">
                      <RoleBadge role={a.role} />
                      <select
                        aria-label={`Rôle de ${a.name}`}
                        className="rounded border border-navy-600 bg-navy-950 px-1.5 py-1 text-xs"
                        value={a.role}
                        onChange={(e) => void save(a, { role: e.target.value as Role })}
                      >
                        <option value="user">Utilisateur</option>
                        <option value="manager">Manager</option>
                        <option value="site">Chantier</option>
                        <option value="admin">Administrateur</option>
                      </select>
                    </div>
                  </td>
                  <td className="px-3 py-2">
                    <div className="flex justify-center">
                      {a.role === 'admin' || a.role === 'site' ? (
                        <span className="text-xs text-slate-400">toujours</span>
                      ) : (
                        <button
                          type="button"
                          role="switch"
                          aria-checked={a.canEdit}
                          aria-label={`Droit de modification pour ${a.name}`}
                          onClick={() => void save(a, { canEdit: !a.canEdit })}
                          className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold ${a.canEdit ? 'border-emerald-400/40 bg-emerald-500/15 text-emerald-200' : 'border-navy-600 bg-navy-800 text-slate-300'}`}
                        >
                          <Icon name={a.canEdit ? 'edit' : 'eye'} className="h-3.5 w-3.5" />
                          {a.canEdit ? 'Autorisée' : 'Lecture seule'}
                        </button>
                      )}
                    </div>
                  </td>
                  <td className="px-3 py-2">
                    <div className="flex justify-center">
                      {a.role === 'admin' ? (
                        <span className="text-xs text-slate-400">toujours</span>
                      ) : auth.cloud ? (
                        <span className="text-xs text-slate-500" title="Dans la version cloud, la gestion des pièces par un compte autorisé sera activée avec la mise en ligne">administrateur seul</span>
                      ) : a.role === 'site' ? (
                        <span className="text-xs text-slate-500">—</span>
                      ) : (
                        <button
                          type="button"
                          role="switch"
                          aria-checked={a.canParts && a.canEdit}
                          aria-label={`Droit de gérer les pièces pour ${a.name}`}
                          disabled={!a.canEdit}
                          title={a.canEdit ? 'Créer, modifier et supprimer des pièces' : 'Il faut d’abord le droit de modification'}
                          onClick={() => void save(a, { canParts: !a.canParts })}
                          className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold disabled:opacity-40 ${a.canParts && a.canEdit ? 'border-emerald-400/40 bg-emerald-500/15 text-emerald-200' : 'border-navy-600 bg-navy-800 text-slate-300'}`}
                        >
                          <Icon name="edit" className="h-3.5 w-3.5" />
                          {a.canParts && a.canEdit ? 'Autorisée' : 'Non'}
                        </button>
                      )}
                    </div>
                  </td>
                  <td className="px-3 py-2">
                    <select
                      aria-label={`Espace de ${a.name}`}
                      className="rounded border border-navy-600 bg-navy-950 px-1.5 py-1 text-xs"
                      value={a.profile ?? ''}
                      onChange={(e) => void save(a, { profile: e.target.value || null })}
                    >
                      <option value="">— aucun (tous) —</option>
                      {users.users.map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.name}
                        </option>
                      ))}
                    </select>
                    {a.profile && !profileName(a.profile) && <p className="text-[11px] text-amber-300">espace supprimé</p>}
                  </td>
                  <td className="px-3 py-2 text-center">
                    <input
                      type="checkbox"
                      aria-label={`Compte ${a.name} actif`}
                      className="h-4 w-4 accent-[var(--color-accent)]"
                      checked={a.active}
                      disabled={me}
                      onChange={(e) => void save(a, { active: e.target.checked })}
                    />
                  </td>
                  <td className="px-3 py-2 text-xs text-slate-400">{when(a.lastLogin)}</td>
                  <td className="px-3 py-2">
                    <div className="flex justify-end gap-1">
                      <Button size="sm" variant="ghost" icon="key" onClick={() => setReset({ acc: a, password: generatePassword() })}>
                        Mot de passe
                      </Button>
                      <Button
                        size="sm"
                        variant="danger"
                        icon="trash"
                        disabled={me}
                        aria-label={`Supprimer le compte ${a.name}`}
                        onClick={async () => {
                          if (!confirm(`Supprimer le compte « ${a.username} » ? La personne ne pourra plus se connecter. Les rapports et photos ne sont pas supprimés.`)) return;
                          try {
                            await authApi.remove(a.id);
                            toast('Compte supprimé.', 'success');
                            load();
                          } catch (e) {
                            toast((e as Error).message, 'error');
                          }
                        }}
                      />
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="grid gap-3 md:grid-cols-3">
        {(Object.keys(ROLE_HELP) as Role[]).map((r) => (
          <div key={r} className="rounded-lg border border-navy-700 bg-navy-900/60 p-3 text-sm">
            <RoleBadge role={r} />
            <p className="mt-1.5 text-slate-300">{ROLE_HELP[r]}</p>
          </div>
        ))}
      </div>
      <p className="text-xs text-slate-500">
        {auth.cloud ? (
          'Mot de passe administrateur oublié : il se réinitialise depuis le tableau de bord Supabase.'
        ) : (
          <>
            Mot de passe administrateur oublié : sur le PC serveur, lancez <span className="font-mono text-slate-400">npm run reset-password -- &lt;identifiant&gt; &lt;nouveau&gt;</span>.
          </>
        )}
      </p>

      <Modal open={!!reset} onClose={() => setReset(null)} title={`Nouveau mot de passe — ${reset?.acc.name ?? ''}`}>
        {reset && (
          <form
            className="space-y-3"
            onSubmit={async (e) => {
              e.preventDefault();
              if (await save(reset.acc, { password: reset.password })) {
                toast('Mot de passe changé. La personne doit se reconnecter.', 'success');
                setReset(null);
              }
            }}
          >
            <Field label="Nouveau mot de passe" htmlFor="rs-pass" hint="Communiquez-le à la personne ; elle pourra le changer depuis son menu.">
              <div className="flex gap-1">
                <input id="rs-pass" className={`${inputCls} font-mono`} minLength={8} required value={reset.password} onChange={(e) => setReset({ ...reset, password: e.target.value })} />
                <Button type="button" variant="secondary" icon="refresh" aria-label="Générer" onClick={() => setReset({ ...reset, password: generatePassword() })} />
              </div>
            </Field>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={() => setReset(null)}>
                Annuler
              </Button>
              <Button type="submit" variant="primary" icon="check">
                Enregistrer
              </Button>
            </div>
          </form>
        )}
      </Modal>

      {/* phase 3: history of the changes and automatic backups */}
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_380px]">
        <HistoryPanel />
        {!auth.cloud && <BackupsPanel />}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------ Own password
export function PasswordModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [cur, setCur] = useState('');
  const [next, setNext] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) {
      setCur('');
      setNext('');
      setAgain('');
    }
  }, [open]);
  return (
    <Modal open={open} onClose={onClose} title="Changer mon mot de passe">
      <form
        className="space-y-3"
        onSubmit={async (e) => {
          e.preventDefault();
          if (next !== again) return toast('Les deux nouveaux mots de passe sont différents.', 'error');
          setBusy(true);
          try {
            await authApi.changePassword(cur, next);
            toast('Mot de passe changé.', 'success');
            onClose();
          } catch (err) {
            toast((err as Error).message, 'error');
          } finally {
            setBusy(false);
          }
        }}
      >
        <Field label="Mot de passe actuel" htmlFor="pw-cur">
          <input id="pw-cur" type="password" className={inputCls} autoComplete="current-password" required value={cur} onChange={(e) => setCur(e.target.value)} />
        </Field>
        <Field label="Nouveau mot de passe" htmlFor="pw-new" hint="8 caractères minimum.">
          <input id="pw-new" type="password" className={inputCls} autoComplete="new-password" minLength={8} required value={next} onChange={(e) => setNext(e.target.value)} />
        </Field>
        <Field label="Confirmer" htmlFor="pw-again">
          <input id="pw-again" type="password" className={inputCls} autoComplete="new-password" required value={again} onChange={(e) => setAgain(e.target.value)} />
        </Field>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>
            Annuler
          </Button>
          <Button type="submit" variant="primary" icon="check" disabled={busy}>
            Changer
          </Button>
        </div>
      </form>
    </Modal>
  );
}
