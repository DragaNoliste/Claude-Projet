/**
 * Cloud membership → the account the application already knows (features/account/auth.ts), so that the
 * existing screens keep working. The real protection is in the database (supabase/migrations, Row Level Security);
 * this only decides what the interface shows.
 *
 *   admin                         → administrator
 *   editor / viewer + cost access → manager   (viewer: read only)
 *   editor / viewer               → user      (viewer: read only)
 *   site                          → site      (construction site staff: the parts follow-up only)
 */
import type { Account } from '../features/account/auth.ts';

export type CloudRole = 'admin' | 'editor' | 'viewer' | 'site';

export interface Membership {
  workspace_id: string;
  role: CloudRole;
  /** null = every space */
  space_id: string | null;
  sees_costs: boolean;
  active: boolean;
}

export const CLOUD_ROLE_LABEL: Record<CloudRole, string> = { admin: 'Administrateur', editor: 'Éditeur', viewer: 'Lecteur', site: 'Chantier' };

/** The reverse: what the application's account form asks for → the cloud membership. */
export function toCloudRights(role: Account['role'], canEdit: boolean): { role: CloudRole; sees_costs: boolean } {
  if (role === 'admin') return { role: 'admin', sees_costs: true };
  if (role === 'site') return { role: 'site', sees_costs: false };
  return { role: canEdit ? 'editor' : 'viewer', sees_costs: role === 'manager' };
}

export function toAccount(user: { id: string; email?: string; created_at?: string }, fullName: string, m: Membership): Account {
  const email = user.email ?? '';
  return {
    id: user.id,
    username: email,
    name: fullName.trim() || email.split('@')[0],
    role: m.role === 'admin' ? 'admin' : m.role === 'site' ? 'site' : m.sees_costs ? 'manager' : 'user',
    canEdit: m.role !== 'viewer',
    profile: m.space_id,
    active: m.active,
    created: user.created_at ? Date.parse(user.created_at) : 0,
    lastLogin: null,
  };
}
