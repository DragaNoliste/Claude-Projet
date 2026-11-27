/**
 * Accounts and sessions (server mode). The server checks every request: a read-only account
 * cannot modify anything even outside the interface. The interface only mirrors those rights.
 */
import { createContext, useContext } from 'react';

export type Role = 'admin' | 'manager' | 'user';
export interface Account {
  id: string;
  username: string;
  name: string;
  role: Role;
  /** may add / modify data (always true for the administrator) */
  canEdit: boolean;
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

export const ROLE_LABEL: Record<Role, string> = { admin: 'Administrateur', manager: 'Manager', user: 'Utilisateur' };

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

export const authApi = {
  status: () => call<AuthStatus>('GET', 'auth/status'),
  login: (username: string, password: string) => call<{ user: Account }>('POST', 'auth/login', { username, password }),
  setup: (username: string, name: string, password: string, profile: string | null) => call<{ user: Account }>('POST', 'auth/setup', { username, name, password, profile }),
  logout: () => call('POST', 'auth/logout'),
  changePassword: (current: string, next: string) => call('POST', 'auth/password', { current, next }),
  list: () => call<Account[]>('GET', 'accounts'),
  create: (a: Partial<Account> & { password: string }) => call<Account>('POST', 'accounts', a),
  update: (id: string, a: Partial<Account> & { password?: string }) => call<Account>('PUT', `accounts/${encodeURIComponent(id)}`, a),
  remove: (id: string) => call('DELETE', `accounts/${encodeURIComponent(id)}`),
};

export interface AuthState {
  /** null in browser mode (no server): single local user, full rights */
  user: Account | null;
  canEdit: boolean;
  isAdmin: boolean;
  /** manager or administrator: access to the management overview */
  isManager: boolean;
  logout: () => void;
}
export const AuthContext = createContext<AuthState>({ user: null, canEdit: true, isAdmin: true, isManager: true, logout: () => {} });
export const useAuth = () => useContext(AuthContext);
