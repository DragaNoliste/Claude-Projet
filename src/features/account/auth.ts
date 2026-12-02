/**
 * Accounts and sessions (server mode). The server checks every request: a read-only account
 * cannot modify anything even outside the interface. The interface only mirrors those rights.
 */
import { createContext, useContext } from 'react';

/** `site`: people on the construction site; they only see the parts of a project and fill the site columns. */
export type Role = 'admin' | 'manager' | 'user' | 'site';
export interface Account {
  id: string;
  username: string;
  name: string;
  role: Role;
  /** may add / modify data (always true for the administrator) */
  canEdit: boolean;
  /** may create, edit and delete parts: the administrator, and the accounts he gave that right to */
  canParts?: boolean;
  /** data space (KHALID, NAJIB…) opened at login */
  profile: string | null;
  active: boolean;
  created: number;
  lastLogin: number | null;
}
export interface AuthStatus {
  setupNeeded: boolean;
  setupAllowed: boolean;
  user: Account | null;
}

export const ROLE_LABEL: Record<Role, string> = { admin: 'Administrateur', manager: 'Manager', user: 'Utilisateur', site: 'Chantier' };

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(`/api/${path}`, {
    method,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: 'no-store',
  });
  const data = (await r.json().catch(() => ({}))) as { error?: string; refused?: boolean };
  if (!r.ok || data.refused) throw new Error(data.error || `Erreur ${r.status}`);
  return data as T;
}

type ChangePassword = (current: string, next: string) => Promise<unknown>;
const serverPassword: ChangePassword = (current, next) => call('POST', 'auth/password', { current, next });
let passwordImpl = serverPassword;
/** The cloud version changes the password in Supabase (null = back to the server). */
export function setPasswordChange(fn: ChangePassword | null) {
  passwordImpl = fn ?? serverPassword;
}

/** Administration of the accounts. */
export interface AccountsApi {
  list(): Promise<Account[]>;
  create(a: Partial<Account> & { password: string }): Promise<Account>;
  update(id: string, a: Partial<Account> & { password?: string }): Promise<Account>;
  remove(id: string): Promise<unknown>;
}
const serverAccounts: AccountsApi = {
  list: () => call<Account[]>('GET', 'accounts'),
  create: (a) => call<Account>('POST', 'accounts', a),
  update: (id, a) => call<Account>('PUT', `accounts/${encodeURIComponent(id)}`, a),
  remove: (id) => call('DELETE', `accounts/${encodeURIComponent(id)}`),
};
let accountsImpl = serverAccounts;
/** The cloud version administers the accounts through Supabase (null = back to the server). */
export function setAccountsApi(api: AccountsApi | null) {
  accountsImpl = api ?? serverAccounts;
}

export const authApi = {
  status: () => call<AuthStatus>('GET', 'auth/status'),
  login: (username: string, password: string) => call<{ user: Account }>('POST', 'auth/login', { username, password }),
  setup: (username: string, name: string, password: string, profile: string | null) => call<{ user: Account }>('POST', 'auth/setup', { username, name, password, profile }),
  logout: () => call('POST', 'auth/logout'),
  changePassword: (current: string, next: string) => passwordImpl(current, next),
  list: () => accountsImpl.list(),
  create: (a: Partial<Account> & { password: string }) => accountsImpl.create(a),
  update: (id: string, a: Partial<Account> & { password?: string }) => accountsImpl.update(id, a),
  remove: (id: string) => accountsImpl.remove(id),
};

export interface AuthState {
  /** null in browser mode (no server): single local user, full rights */
  user: Account | null;
  canEdit: boolean;
  /** may create, edit and delete parts (the administrator, or an account he authorised) */
  canParts: boolean;
  isAdmin: boolean;
  /** manager or administrator: access to the management overview */
  isManager: boolean;
  logout: () => void;
  /** cloud version under construction: the pages that still need the local server are hidden */
  cloud?: boolean;
}
export const AuthContext = createContext<AuthState>({ user: null, canEdit: true, canParts: true, isAdmin: true, isManager: true, logout: () => {} });
export const useAuth = () => useContext(AuthContext);
