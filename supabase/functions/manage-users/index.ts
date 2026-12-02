// Controle Production: user management (list, create, change, remove), for the administrator only.
// Runs inside Supabase (Edge Function "manage-users"): the secret key stays on the server and is never sent to the
// browser. Every request must carry the signed-in user's token; the function checks that this user is an active
// administrator of the workspace before doing anything.
//
// In the function's settings, "Verify JWT with legacy secret" is OFF: the token is checked below.

export interface Member {
  user_id: string;
  role: 'admin' | 'editor' | 'viewer' | 'site';
  space_id: string | null;
  sees_costs: boolean;
  active: boolean;
}
export interface Person {
  email: string;
  name: string;
  created_at: string | null;
  last_sign_in_at: string | null;
}
/** What the function needs from the database and from Auth (the tests give an in-memory one). */
export interface Directory {
  userOfToken(token: string): Promise<string | null>;
  members(workspace: string): Promise<Member[]>;
  /** is this user also a member of another workspace? */
  memberElsewhere(workspace: string, user: string): Promise<boolean>;
  spaceExists(workspace: string, space: string): Promise<boolean>;
  person(user: string): Promise<Person>;
  createUser(email: string, password: string, name: string): Promise<string>;
  setName(user: string, name: string, email: string): Promise<void>;
  setPassword(user: string, password: string): Promise<void>;
  setBlocked(user: string, blocked: boolean): Promise<void>;
  deleteUser(user: string): Promise<void>;
  addMember(workspace: string, member: Member): Promise<void>;
  changeMember(workspace: string, member: Member): Promise<void>;
}

/** An answer meant for the person (shown in the application). */
export class Refusal extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

const HEADERS = {
  'Access-Control-Allow-Origin': '*', // the protection is the signed-in token, not the origin
  'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Content-Type': 'application/json',
  'Cache-Control': 'no-store',
};
const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: HEADERS });

const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const checkPassword = (p: unknown): string => {
  if (typeof p !== 'string' || p.length < 8 || p.length > 72) throw new Refusal('Mot de passe : 8 à 72 caractères.');
  return p;
};

export async function manage(directory: Directory, caller: string, body: Record<string, unknown>) {
  const workspace = text(body.workspace, 60);
  const members = workspace ? await directory.members(workspace) : [];
  const me = members.find((m) => m.user_id === caller);
  if (!me || !me.active || me.role !== 'admin') throw new Refusal('Réservé à l’administrateur.', 403);

  const describe = async (m: Member) => ({ ...m, ...(await directory.person(m.user_id)) });
  const target = () => {
    const m = members.find((x) => x.user_id === body.user_id);
    if (!m) throw new Refusal('Compte introuvable.', 404);
    return m;
  };
  const anotherAdmin = (user: string) => members.some((m) => m.user_id !== user && m.active && m.role === 'admin');
  /** role, space, cost access and state asked for, checked */
  const wanted = async (current: Member): Promise<Member> => {
    const role = (body.role ?? current.role) as Member['role'];
    if (!['admin', 'editor', 'viewer', 'site'].includes(role)) throw new Refusal('Rôle inconnu.');
    let space = body.space_id === undefined ? current.space_id : text(body.space_id, 60) || null;
    if (role === 'admin' || role === 'site') space = null; // an administrator sees every space; site staff have no space (parts follow-up only)
    if (space && !(await directory.spaceExists(workspace, space))) throw new Refusal('Espace inconnu.');
    return {
      user_id: current.user_id,
      role,
      space_id: space,
      sees_costs: role === 'admin' || (role !== 'site' && (body.sees_costs === undefined ? current.sees_costs : body.sees_costs === true)),
      active: body.active === undefined ? current.active : body.active === true,
    };
  };

  if (body.action === 'list') return { users: await Promise.all(members.map(describe)) };

  if (body.action === 'create') {
    const email = text(body.email, 200).toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Refusal('Adresse e-mail invalide.');
    const password = checkPassword(body.password);
    const name = text(body.name, 80) || email.split('@')[0];
    const member = await wanted({ user_id: '', role: 'viewer', space_id: null, sees_costs: false, active: true });
    const user = await directory.createUser(email, password, name);
    try {
      await directory.setName(user, name, email);
      await directory.addMember(workspace, { ...member, user_id: user });
    } catch (e) {
      await directory.deleteUser(user); // no account left half made
      throw e;
    }
    return { user: await describe({ ...member, user_id: user }) };
  }

  if (body.action === 'update') {
    const current = target();
    const next = await wanted(current);
    const password = body.password === undefined || body.password === '' ? null : checkPassword(body.password);
    if (current.user_id === caller && (!next.active || next.role !== 'admin') && !anotherAdmin(caller)) throw new Refusal('Il faut garder au moins un administrateur actif.');
    if (current.user_id === caller && !next.active) throw new Refusal('Vous ne pouvez pas désactiver votre propre compte.');
    if (current.role === 'admin' && current.active && (next.role !== 'admin' || !next.active) && !anotherAdmin(current.user_id)) throw new Refusal('Il faut garder au moins un administrateur actif.');
    // password and blocking concern the whole account: not allowed for someone who also belongs elsewhere
    const shared = await directory.memberElsewhere(workspace, current.user_id);
    if (password && shared) throw new Refusal('Ce compte est partagé avec un autre espace de travail : mot de passe non modifiable ici.');
    await directory.changeMember(workspace, next);
    const name = text(body.name, 80);
    if (name) await directory.setName(current.user_id, name, (await directory.person(current.user_id)).email);
    if (password) await directory.setPassword(current.user_id, password);
    if (!shared && next.active !== current.active) await directory.setBlocked(current.user_id, !next.active);
    return { user: await describe(next) };
  }

  if (body.action === 'remove') {
    const current = target();
    if (current.user_id === caller) throw new Refusal('Vous ne pouvez pas supprimer votre propre compte.');
    if (current.role === 'admin' && current.active && !anotherAdmin(current.user_id)) throw new Refusal('Il faut garder au moins un administrateur actif.');
    if (await directory.memberElsewhere(workspace, current.user_id)) throw new Refusal('Ce compte est partagé avec un autre espace de travail : désactivez-le plutôt.');
    await directory.deleteUser(current.user_id);
    return { ok: true };
  }

  throw new Refusal('Demande inconnue.');
}

export async function handle(directory: Directory, req: Request): Promise<Response> {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: HEADERS });
  if (req.method !== 'POST') return answer(405, { error: 'Méthode non prise en charge.' });
  try {
    const token = /^Bearer\s+(.+)$/i.exec(req.headers.get('authorization') ?? '')?.[1];
    const caller = token ? await directory.userOfToken(token) : null;
    if (!caller) return answer(401, { error: 'Session expirée : reconnectez-vous.' });
    const raw = await req.text();
    if (raw.length > 10_000) return answer(413, { error: 'Demande trop volumineuse.' });
    let body: Record<string, unknown>;
    try {
      body = JSON.parse(raw);
    } catch {
      return answer(400, { error: 'Demande illisible.' });
    }
    return answer(200, await manage(directory, caller, body ?? {}));
  } catch (e) {
    if (e instanceof Refusal) return answer(e.status, { error: e.message });
    console.error(e);
    return answer(500, { error: 'Erreur du serveur : réessayez ou consultez le journal de la fonction.' });
  }
}

// ------------------------------------------------------------------ Supabase (only when running in Supabase)
// deno-lint-ignore no-explicit-any
declare const Deno: any;

if (typeof Deno !== 'undefined') {
  const { createClient } = await import('npm:@supabase/supabase-js@2');
  const keys = JSON.parse(Deno.env.get('SUPABASE_SECRET_KEYS') ?? '{}');
  const secret = keys.default ?? Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  const db = createClient(Deno.env.get('SUPABASE_URL'), secret, { auth: { persistSession: false, autoRefreshToken: false } });

  // deno-lint-ignore no-explicit-any
  const ok = <T extends { error: any }>(r: T): T => {
    if (!r.error) return r;
    if (r.error.code === 'email_exists' || /already (been )?registered/i.test(r.error.message)) throw new Refusal('Un compte existe déjà avec cette adresse.');
    if (r.error.code === 'weak_password') throw new Refusal('Mot de passe trop faible : choisissez-en un plus long.');
    if (/at least one active administrator/i.test(r.error.message)) throw new Refusal('Il faut garder au moins un administrateur actif.');
    throw new Error(r.error.message);
  };
  const columns = 'user_id, role, space_id, sees_costs, active';

  const directory: Directory = {
    userOfToken: async (token) => (await db.auth.getUser(token)).data.user?.id ?? null,
    members: async (w) => ok(await db.from('memberships').select(columns).eq('workspace_id', w).order('created_at')).data as Member[],
    memberElsewhere: async (w, u) => ok(await db.from('memberships').select('workspace_id').eq('user_id', u).neq('workspace_id', w)).data!.length > 0,
    spaceExists: async (w, s) => ok(await db.from('spaces').select('id').eq('workspace_id', w).eq('id', s)).data!.length > 0,
    person: async (u) => {
      const user = ok(await db.auth.admin.getUserById(u)).data.user!;
      const profile = ok(await db.from('profiles').select('full_name').eq('id', u).maybeSingle()).data;
      return { email: user.email ?? '', name: profile?.full_name ?? '', created_at: user.created_at ?? null, last_sign_in_at: user.last_sign_in_at ?? null };
    },
    createUser: async (email, password, name) => ok(await db.auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name: name } })).data.user!.id,
    setName: async (u, name, email) => void ok(await db.from('profiles').upsert({ id: u, full_name: name, username: email })),
    setPassword: async (u, password) => void ok(await db.auth.admin.updateUserById(u, { password })),
    setBlocked: async (u, blocked) => void ok(await db.auth.admin.updateUserById(u, { ban_duration: blocked ? '876000h' : 'none' })),
    deleteUser: async (u) => void ok(await db.auth.admin.deleteUser(u)),
    addMember: async (w, m) => void ok(await db.from('memberships').insert({ workspace_id: w, ...m })),
    changeMember: async (w, { user_id, ...m }) => void ok(await db.from('memberships').update(m).eq('workspace_id', w).eq('user_id', user_id)),
  };

  Deno.serve((req: Request) => handle(directory, req));
}
