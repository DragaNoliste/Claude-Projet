/** Sign-in with e-mail and password, and who the signed-in person is in the workspace. */
import type { Account } from '../features/account/auth';
import { supabase } from './client';
import { toAccount, type Membership } from './roles';

export interface CloudSession {
  account: Account;
  membership: Membership;
  workspace: string;
  /** the spaces this account may see */
  spaces: { id: string; name: string }[];
}

const db = () => {
  if (!supabase) throw new Error('Connexion au cloud non configurée.');
  return supabase;
};

export async function signIn(email: string, password: string): Promise<void> {
  const { error } = await db().auth.signInWithPassword({ email: email.trim(), password });
  if (!error) return;
  if (error.code === 'invalid_credentials') throw new Error('E-mail ou mot de passe incorrect.');
  if (error.status === 429) throw new Error('Trop de tentatives. Réessayez dans quelques minutes.');
  throw new Error(`Connexion impossible : ${error.message}`);
}

/** The current password is checked first, so that an unattended open session cannot be used to change it. */
export async function changePassword(email: string, current: string, next: string): Promise<void> {
  const check = await db().auth.signInWithPassword({ email, password: current });
  if (check.error) throw new Error(check.error.code === 'invalid_credentials' ? 'Mot de passe actuel incorrect.' : `Vérification impossible : ${check.error.message}`);
  const { error } = await db().auth.updateUser({ password: next });
  if (!error) return;
  if (error.code === 'same_password') throw new Error('Le nouveau mot de passe doit être différent de l’actuel.');
  if (error.code === 'weak_password') throw new Error('Mot de passe trop faible : choisissez-en un plus long.');
  throw new Error(`Changement impossible : ${error.message}`);
}

/** Calls the protected user management function; the signed-in token is sent with the request. */
export async function manageUsers(body: Record<string, unknown>): Promise<unknown> {
  const { data, error } = await db().functions.invoke('manage-users', { body });
  if (!error) return data;
  const response = (error as { context?: unknown }).context;
  if (response instanceof Response) {
    const message = ((await response.json().catch(() => null)) as { error?: string; message?: string } | null)?.error;
    if (message) throw new Error(message);
    if (response.status === 404) throw new Error('La gestion des utilisateurs n’est pas encore installée (fonction « manage-users »).');
    throw new Error(`Gestion des utilisateurs indisponible (erreur ${response.status}).`);
  }
  throw new Error('Gestion des utilisateurs injoignable : vérifiez la connexion et que la fonction « manage-users » est déployée.');
}

export async function signOut(): Promise<void> {
  // this device only: the other devices of the same person stay signed in
  await db().auth.signOut({ scope: 'local' });
}

/** null = not signed in. Throws when signed in without access to a workspace. */
export async function loadSession(): Promise<CloudSession | null> {
  const s = db();
  const { data: stored } = await s.auth.getSession();
  if (!stored.session) return null;
  // ask the server: a stored session may belong to a user who was removed since
  const { data, error } = await s.auth.getUser();
  if (error || !data.user) {
    if (error && !error.status) throw new Error('Serveur injoignable : vérifiez la connexion Internet.');
    await signOut();
    return null;
  }
  const user = data.user;

  const m = await s.from('memberships').select('workspace_id, role, space_id, sees_costs, active').eq('user_id', user.id).eq('active', true).limit(1).maybeSingle<Membership>();
  if (m.error) throw new Error(`Lecture des droits impossible : ${m.error.message}`);
  if (!m.data) throw new Error('Ce compte n’a pas encore accès. Demandez à l’administrateur.');

  const [profile, workspace, spaces] = await Promise.all([
    s.from('profiles').select('full_name').eq('id', user.id).maybeSingle<{ full_name: string }>(),
    s.from('workspaces').select('name').eq('id', m.data.workspace_id).single<{ name: string }>(),
    s.from('spaces').select('id, name').eq('workspace_id', m.data.workspace_id).order('name'),
  ]);
  const failed = profile.error ?? workspace.error ?? spaces.error;
  if (failed) throw new Error(`Lecture impossible : ${failed.message}`);

  return {
    account: toAccount(user, profile.data?.full_name ?? '', m.data),
    membership: m.data,
    workspace: workspace.data!.name,
    spaces: spaces.data ?? [],
  };
}
