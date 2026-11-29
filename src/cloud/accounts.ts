/**
 * The administration page in the cloud: the same operations as the local server's accounts, done by the protected
 * function "manage-users" (supabase/functions/manage-users). The user name is the e-mail address.
 */
import type { Account, AccountsApi } from '../features/account/auth.ts';
import { toAccount, toCloudRights, type Membership } from './roles.ts';

interface CloudUser extends Omit<Membership, 'workspace_id'> {
  user_id: string;
  email: string;
  name: string;
  created_at: string | null;
  last_sign_in_at: string | null;
}
export type Invoke = (body: Record<string, unknown>) => Promise<unknown>;

export function createCloudAccounts(invoke: Invoke, workspace: string): AccountsApi {
  const call = async <T>(body: Record<string, unknown>) => (await invoke({ ...body, workspace })) as T;
  const account = (u: CloudUser): Account => ({
    ...toAccount({ id: u.user_id, email: u.email, created_at: u.created_at ?? undefined }, u.name, { ...u, workspace_id: workspace }),
    lastLogin: u.last_sign_in_at ? Date.parse(u.last_sign_in_at) : null,
  });
  const fields = (a: Partial<Account> & { password?: string }) => ({
    ...(a.role === undefined ? {} : toCloudRights(a.role, !!a.canEdit)),
    ...(a.profile === undefined ? {} : { space_id: a.profile }),
    ...(a.active === undefined ? {} : { active: a.active }),
    ...(a.name ? { name: a.name } : {}),
    ...(a.password ? { password: a.password } : {}),
  });
  return {
    list: async () => (await call<{ users: CloudUser[] }>({ action: 'list' })).users.map(account),
    create: async (a) => account((await call<{ user: CloudUser }>({ action: 'create', email: a.username, ...fields(a) })).user),
    update: async (id, a) => account((await call<{ user: CloudUser }>({ action: 'update', user_id: id, ...fields(a) })).user),
    remove: async (id) => void (await call({ action: 'remove', user_id: id })),
  };
}
