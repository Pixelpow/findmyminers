import crypto from 'crypto';
import fs from 'fs/promises';
import path from 'path';
import type { NextApiRequest, NextApiResponse } from 'next';
import { generateTotpSecret, totpUri, verifyTotp } from '@/lib/totp';

export type SaasUser = {
  id: string;
  name: string;
  email: string;
  passwordHash: string;
  passwordSalt: string;
  createdAt: number;
  /** Second facteur (lib/totp) : secret en base 32, pose a la preparation. */
  totpSecret?: string;
  /** Vrai une fois le premier code confirme : la connexion l'exige alors. */
  totpEnabled?: boolean;
  /** Dernier pas de 30 s accepte : un code ne sert qu'une fois. */
  totpLastStep?: number;
  /** Codes de secours restants (empreintes SHA-256) : chacun ne sert qu'une fois. */
  backupCodes?: string[];
  /** Lien « mot de passe oublie » en cours : empreinte du jeton et echeance. */
  reset?: { tokenHash: string; expiresAt: number };
  /**
   * Confirmation de l'adresse en attente : empreinte du jeton envoye a
   * l'inscription et echeance. Absent : adresse confirmee (ou compte d'avant
   * cette verification).
   */
  emailVerify?: { tokenHash: string; expiresAt: number };
  emailVerifiedAt?: number;
};

export type SaasOrganization = {
  id: string;
  name: string;
  slug: string;
  createdAt: number;
};

export type SaasMembership = {
  userId: string;
  orgId: string;
  role: 'owner' | 'admin' | 'member';
  createdAt: number;
};

export type SaasSession = {
  token: string;
  userId: string;
  orgId: string;
  createdAt: number;
  expiresAt: number;
};

type SaasStore = {
  users: SaasUser[];
  organizations: SaasOrganization[];
  memberships: SaasMembership[];
  sessions: SaasSession[];
};

const DATA_DIR = path.join(process.cwd(), 'data');
const AUTH_FILE = path.join(DATA_DIR, 'saas-auth.json');
const SESSION_COOKIE = 'findmyminers_session';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const defaultStore: SaasStore = {
  users: [],
  organizations: [],
  memberships: [],
  sessions: [],
};

function makeId(prefix: string) {
  return `${prefix}_${crypto.randomBytes(8).toString('hex')}`;
}

function hashPassword(password: string, salt: string) {
  return crypto.pbkdf2Sync(password, salt, 120_000, 32, 'sha256').toString('hex');
}

function parseCookies(req: NextApiRequest): Record<string, string> {
  const header = req.headers.cookie;
  if (!header) return {};
  return header.split(';').reduce<Record<string, string>>((acc, pair) => {
    const [k, ...rest] = pair.trim().split('=');
    acc[k] = decodeURIComponent(rest.join('='));
    return acc;
  }, {});
}

async function ensureStore() {
  await fs.mkdir(DATA_DIR, { recursive: true });
  try {
    await fs.access(AUTH_FILE);
  } catch {
    await fs.writeFile(AUTH_FILE, JSON.stringify(defaultStore, null, 2), 'utf-8');
  }
}

async function readStore(): Promise<SaasStore> {
  await ensureStore();
  const raw = await fs.readFile(AUTH_FILE, 'utf-8');
  try {
    const parsed = JSON.parse(raw) as SaasStore;
    return {
      users: Array.isArray(parsed.users) ? parsed.users : [],
      organizations: Array.isArray(parsed.organizations) ? parsed.organizations : [],
      memberships: Array.isArray(parsed.memberships) ? parsed.memberships : [],
      sessions: Array.isArray(parsed.sessions) ? parsed.sessions : [],
    };
  } catch {
    return { ...defaultStore };
  }
}

async function writeStore(store: SaasStore) {
  await ensureStore();
  await fs.writeFile(AUTH_FILE, JSON.stringify(store, null, 2), 'utf-8');
}

function sanitizeUser(user: SaasUser) {
  return { id: user.id, name: user.name, email: user.email, createdAt: user.createdAt, emailVerified: !user.emailVerify };
}

function setSessionCookie(res: NextApiResponse, token: string) {
  const parts = [
    `${SESSION_COOKIE}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}`,
  ];
  if (process.env.NODE_ENV === 'production') parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

export function clearSessionCookie(res: NextApiResponse) {
  const parts = [
    `${SESSION_COOKIE}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0',
  ];
  if (process.env.NODE_ENV === 'production') parts.push('Secure');
  res.setHeader('Set-Cookie', parts.join('; '));
}

function slugify(name: string) {
  return name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)+/g, '')
    .slice(0, 40) || 'org';
}

async function createSession(store: SaasStore, userId: string, orgId: string) {
  const token = makeId('sess');
  const now = Date.now();
  const session: SaasSession = {
    token,
    userId,
    orgId,
    createdAt: now,
    expiresAt: now + SESSION_TTL_MS,
  };
  store.sessions = [...store.sessions.filter((s) => s.expiresAt > now), session];
  await writeStore(store);
  return session;
}

export async function signupAndCreateSession(
  input: { name: string; email: string; password: string; organizationName?: string },
  res: NextApiResponse,
) {
  const store = await readStore();
  const email = input.email.trim().toLowerCase();
  if (!email || !input.password.trim()) throw new Error('Email et mot de passe requis');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Adresse e-mail invalide.');
  // Ce compte donnera acces a une flotte : pas de mot de passe de six lettres.
  if (input.password.length < 10) throw new Error('Mot de passe trop court : 10 caractères au moins.');

  if (store.users.some((u) => u.email === email)) {
    throw new Error('Cet email est déjà utilisé');
  }

  const now = Date.now();
  const salt = crypto.randomBytes(16).toString('hex');
  // Jeton du lien de confirmation, envoye a l'adresse donnee (api/auth/signup).
  const verifyToken = crypto.randomBytes(32).toString('hex');
  const user: SaasUser = {
    id: makeId('usr'),
    name: input.name.trim() || email.split('@')[0] || 'Operator',
    email,
    passwordSalt: salt,
    passwordHash: hashPassword(input.password, salt),
    createdAt: now,
    emailVerify: { tokenHash: sha256(verifyToken), expiresAt: now + VERIFY_TTL_MS },
  };

  const baseOrgName = input.organizationName?.trim() || `${user.name}'s Org`;
  let slug = slugify(baseOrgName);
  let suffix = 1;
  while (store.organizations.some((o) => o.slug === slug)) {
    slug = `${slugify(baseOrgName)}-${suffix++}`;
  }

  const org: SaasOrganization = {
    id: makeId('org'),
    name: baseOrgName,
    slug,
    createdAt: now,
  };

  const membership: SaasMembership = {
    userId: user.id,
    orgId: org.id,
    role: 'owner',
    createdAt: now,
  };

  store.users.push(user);
  store.organizations.push(org);
  store.memberships.push(membership);

  const session = await createSession(store, user.id, org.id);
  setSessionCookie(res, session.token);

  return {
    user: sanitizeUser(user),
    organization: org,
    organizations: [org],
    /** A envoyer par e-mail, jamais au navigateur. */
    emailVerifyToken: verifyToken,
  };
}

/** Erreur de connexion dont l'interface a besoin de connaitre la nature. */
export class LoginError extends Error {
  constructor(message: string, readonly code: 'invalid' | 'totp_required' | 'totp_invalid') {
    super(message);
  }
}

const samePassword = (password: string, user: SaasUser) => {
  const expected = Buffer.from(hashPassword(password, user.passwordSalt), 'hex');
  const known = Buffer.from(user.passwordHash, 'hex');
  return expected.length === known.length && crypto.timingSafeEqual(expected, known);
};

const sha256 = (value: string) => crypto.createHash('sha256').update(value).digest('hex');
/** Lettres et chiffres sans ambiguite a la lecture (ni 0/O, ni 1/I/L). */
const BACKUP_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const BACKUP_CODE_COUNT = 8;
const normaliseBackupCode = (code: string) => code.toUpperCase().replace(/[^A-Z0-9]/g, '');

/** Huit codes de secours neufs (« ABCDE-FGHJK ») ; seules leurs empreintes sont gardees. */
function issueBackupCodes(user: SaasUser): string[] {
  const codes = Array.from({ length: BACKUP_CODE_COUNT }, () => {
    const raw = Array.from(crypto.randomBytes(10), (byte) => BACKUP_ALPHABET[byte % BACKUP_ALPHABET.length]).join('');
    return `${raw.slice(0, 5)}-${raw.slice(5)}`;
  });
  user.backupCodes = codes.map((code) => sha256(normaliseBackupCode(code)));
  return codes;
}

/**
 * Verifie et consomme un code du second facteur : les six chiffres de l'appli
 * d'authentification, ou un code de secours (telephone perdu). Modifie
 * `user` : a ecrire ensuite.
 */
function consumeTotp(user: SaasUser, code: string): boolean {
  if (!user.totpSecret) return false;
  if (/^\s*\d{3}\s?\d{3}\s*$/.test(code)) {
    const step = verifyTotp(user.totpSecret, code, Date.now(), user.totpLastStep ?? -1);
    if (step === null) return false;
    user.totpLastStep = step;
    return true;
  }
  const candidate = normaliseBackupCode(code);
  if (candidate.length !== 10 || !user.backupCodes?.length) return false;
  const hash = Buffer.from(sha256(candidate), 'hex');
  const index = user.backupCodes.findIndex((known) => crypto.timingSafeEqual(Buffer.from(known, 'hex'), hash));
  if (index < 0) return false;
  user.backupCodes.splice(index, 1);
  return true;
}

export async function loginAndCreateSession(input: { email: string; password: string; totp?: string }, res: NextApiResponse) {
  const store = await readStore();
  const email = input.email.trim().toLowerCase();
  const user = store.users.find((u) => u.email === email);
  // Meme reponse pour un compte inconnu et un mauvais mot de passe : la
  // connexion ne dit pas quelles adresses ont un compte.
  if (!user || !samePassword(input.password, user)) throw new LoginError('Adresse ou mot de passe incorrect.', 'invalid');

  if (user.totpEnabled) {
    if (!input.totp) throw new LoginError('Code de ton appli d’authentification requis.', 'totp_required');
    if (!consumeTotp(user, input.totp)) throw new LoginError('Code incorrect ou déjà utilisé. Attends le suivant.', 'totp_invalid');
  }

  const memberships = store.memberships.filter((m) => m.userId === user.id);
  const firstOrgId = memberships[0]?.orgId;
  if (!firstOrgId) throw new Error('Aucune organisation associée à ce compte');

  const session = await createSession(store, user.id, firstOrgId);
  setSessionCookie(res, session.token);

  const organizations = store.organizations.filter((org) => memberships.some((m) => m.orgId === org.id));
  const currentOrg = organizations.find((o) => o.id === firstOrgId) || organizations[0];

  return {
    user: sanitizeUser(user),
    organization: currentOrg,
    organizations,
  };
}

/* ------------------------------------------------------------------ */
/*  Second facteur                                                     */
/* ------------------------------------------------------------------ */

async function userOfRequest(req: NextApiRequest): Promise<{ store: SaasStore; user: SaasUser } | null> {
  const token = parseCookies(req)[SESSION_COOKIE];
  if (!token) return null;
  const store = await readStore();
  const session = store.sessions.find((s) => s.token === token && s.expiresAt > Date.now());
  const user = session && store.users.find((u) => u.id === session.userId);
  return user ? { store, user } : null;
}

export async function totpStatus(req: NextApiRequest): Promise<{ enabled: boolean; backupCodesLeft: number } | null> {
  const found = await userOfRequest(req);
  return found ? { enabled: Boolean(found.user.totpEnabled), backupCodesLeft: found.user.backupCodes?.length ?? 0 } : null;
}

/** Prepare l'activation : un secret neuf, a recopier dans l'appli d'authentification. */
export async function beginTotpSetup(req: NextApiRequest): Promise<{ secret: string; uri: string }> {
  const found = await userOfRequest(req);
  if (!found) throw new Error('Session requise.');
  if (found.user.totpEnabled) throw new Error('La double authentification est déjà active.');
  found.user.totpSecret = generateTotpSecret();
  found.user.totpLastStep = undefined;
  await writeStore(found.store);
  return { secret: found.user.totpSecret, uri: totpUri(found.user.totpSecret, found.user.email) };
}

/**
 * Active le second facteur une fois un premier code confirme, et rend les
 * codes de secours : ils ne sont montres que cette fois.
 */
export async function enableTotp(req: NextApiRequest, code: string): Promise<string[]> {
  const found = await userOfRequest(req);
  if (!found) throw new Error('Session requise.');
  if (!found.user.totpSecret) throw new Error('Commence par préparer l’activation.');
  if (!consumeTotp(found.user, code)) throw new Error('Code incorrect. Vérifie l’heure de ton téléphone et réessaie.');
  found.user.totpEnabled = true;
  const codes = issueBackupCodes(found.user);
  await writeStore(found.store);
  return codes;
}

/** Remplace les codes de secours : un code en cours de l'appli est exige. */
export async function regenerateBackupCodes(req: NextApiRequest, code: string): Promise<string[]> {
  const found = await userOfRequest(req);
  if (!found) throw new Error('Session requise.');
  if (!found.user.totpEnabled) throw new Error('Active d’abord la double authentification.');
  if (!/^\s*\d{3}\s?\d{3}\s*$/.test(code) || !consumeTotp(found.user, code)) throw new Error('Code incorrect ou déjà utilisé.');
  const codes = issueBackupCodes(found.user);
  await writeStore(found.store);
  return codes;
}

/* ------------------------------------------------------------------ */
/*  Mot de passe oublie                                                */
/* ------------------------------------------------------------------ */

const RESET_TTL_MS = 30 * 60_000;

/**
 * Prepare un lien de reinitialisation. Rend le jeton a envoyer par e-mail, ou
 * null si l'adresse n'a pas de compte (l'appelant repond pareil dans les deux cas).
 */
export async function requestPasswordReset(rawEmail: string): Promise<{ email: string; token: string } | null> {
  const store = await readStore();
  const email = rawEmail.trim().toLowerCase();
  const user = store.users.find((u) => u.email === email);
  if (!user) return null;
  const token = crypto.randomBytes(32).toString('hex');
  user.reset = { tokenHash: sha256(token), expiresAt: Date.now() + RESET_TTL_MS };
  await writeStore(store);
  return { email: user.email, token };
}

/**
 * Change le mot de passe avec le jeton recu. Le jeton ne sert qu'une fois, et
 * toutes les sessions du compte sont fermees. Le second facteur reste actif.
 */
export async function resetPassword(token: string, password: string): Promise<void> {
  if (password.length < 10) throw new Error('Mot de passe trop court : 10 caractères au moins.');
  if (!/^[a-f0-9]{64}$/.test(token)) throw new Error('Lien invalide ou expiré. Refais une demande.');
  const store = await readStore();
  const hash = Buffer.from(sha256(token), 'hex');
  const now = Date.now();
  const user = store.users.find((u) => u.reset && u.reset.expiresAt > now && crypto.timingSafeEqual(Buffer.from(u.reset.tokenHash, 'hex'), hash));
  if (!user) throw new Error('Lien invalide ou expiré. Refais une demande.');
  user.passwordSalt = crypto.randomBytes(16).toString('hex');
  user.passwordHash = hashPassword(password, user.passwordSalt);
  user.reset = undefined;
  store.sessions = store.sessions.filter((s) => s.userId !== user.id);
  await writeStore(store);
}

/** Duree de vie du lien de confirmation d'adresse. */
const VERIFY_TTL_MS = 48 * 3_600_000;

/**
 * Prepare un nouveau lien de confirmation pour ce compte. Rend le jeton a
 * envoyer, ou null si l'adresse est deja confirmee.
 */
export async function createEmailVerification(userId: string): Promise<{ email: string; token: string } | null> {
  const store = await readStore();
  const user = store.users.find((u) => u.id === userId);
  if (!user || !user.emailVerify) return null;
  const token = crypto.randomBytes(32).toString('hex');
  user.emailVerify = { tokenHash: sha256(token), expiresAt: Date.now() + VERIFY_TTL_MS };
  await writeStore(store);
  return { email: user.email, token };
}

/** Confirme l'adresse avec le jeton recu. Le jeton ne sert qu'une fois. */
export async function verifyEmail(token: string): Promise<void> {
  const invalid = 'Lien invalide ou expiré. Demande un nouveau lien depuis l’application.';
  if (!/^[a-f0-9]{64}$/.test(token)) throw new Error(invalid);
  const store = await readStore();
  const hash = Buffer.from(sha256(token), 'hex');
  const now = Date.now();
  const user = store.users.find((u) => u.emailVerify && u.emailVerify.expiresAt > now && crypto.timingSafeEqual(Buffer.from(u.emailVerify.tokenHash, 'hex'), hash));
  if (!user) throw new Error(invalid);
  user.emailVerify = undefined;
  user.emailVerifiedAt = now;
  await writeStore(store);
}

/** Retire le second facteur : mot de passe ET code en cours exiges. */
export async function disableTotp(req: NextApiRequest, password: string, code: string): Promise<void> {
  const found = await userOfRequest(req);
  if (!found) throw new Error('Session requise.');
  if (!samePassword(password, found.user)) throw new Error('Mot de passe incorrect.');
  if (!consumeTotp(found.user, code)) throw new Error('Code incorrect ou déjà utilisé.');
  found.user.totpEnabled = false;
  found.user.totpSecret = undefined;
  found.user.totpLastStep = undefined;
  found.user.backupCodes = undefined;
  await writeStore(found.store);
}

/**
 * Le pilotage a distance d'une organisation exige que TOUS ses membres aient
 * active le second facteur : un seul compte protege par mot de passe seul
 * suffirait a envoyer des ordres chez elle.
 */
export async function orgHasTwoFactor(orgId: string): Promise<boolean> {
  const store = await readStore();
  const members = store.memberships.filter((m) => m.orgId === orgId);
  if (!members.length) return false;
  return members.every((m) => store.users.find((u) => u.id === m.userId)?.totpEnabled === true);
}

export async function logoutSession(req: NextApiRequest, res: NextApiResponse) {
  const cookies = parseCookies(req);
  const token = cookies[SESSION_COOKIE];
  if (token) {
    const store = await readStore();
    store.sessions = store.sessions.filter((s) => s.token !== token);
    await writeStore(store);
  }
  clearSessionCookie(res);
}

export async function getAuthContext(req: NextApiRequest) {
  // Demo mode: return a fake authenticated user so all API routes work
  if (process.env.DEMO_MODE === '1') {
    return {
      token: 'demo_token',
      user: { id: 'usr_demo', name: 'E. Blackwood', email: 'demo@findmyminers.local', createdAt: Date.now() - 86400000 * 30 },
      organization: { id: 'org_demo', name: 'NovaMining', slug: 'nova-mining', createdAt: Date.now() - 86400000 * 90 },
      organizations: [{ id: 'org_demo', name: 'NovaMining', slug: 'nova-mining', createdAt: Date.now() - 86400000 * 90 }],
      role: 'owner' as const,
    };
  }

  const cookies = parseCookies(req);
  const token = cookies[SESSION_COOKIE];
  const store = await readStore();
  const now = Date.now();
  const session = token ? store.sessions.find((s) => s.token === token && s.expiresAt > now) : null;

  if (session) {
    const user = store.users.find((u) => u.id === session.userId);
    if (user) {
      const memberships = store.memberships.filter((m) => m.userId === user.id);
      const organizations = store.organizations.filter((org) => memberships.some((m) => m.orgId === org.id));
      const currentOrg = organizations.find((o) => o.id === session.orgId) || organizations[0];
      if (currentOrg) {
        return {
          token,
          user: sanitizeUser(user),
          organization: currentOrg,
          organizations,
          role: memberships.find((m) => m.orgId === currentOrg.id)?.role || 'member',
        };
      }
    }
  }

  // Self-hosted local mode: no login required for your own LAN dashboard.
  // Unlike DEMO_MODE this serves REAL data — it just auto-selects an org.
  // Opt-in via LOCAL_MODE=1 so multi-tenant/SaaS deployments are unaffected.
  if (process.env.LOCAL_MODE === '1') {
    const lastSession = [...store.sessions].sort((a, b) => b.createdAt - a.createdAt)[0];
    const orgId = process.env.LOCAL_ORG_ID || lastSession?.orgId || store.organizations[0]?.id || 'public';
    const user = (lastSession && store.users.find((u) => u.id === lastSession.userId))
      || store.users[0]
      || { id: 'usr_local', name: 'Local', email: 'local@findmyminers.local', passwordHash: '', passwordSalt: '', createdAt: Date.now() };
    const organization = store.organizations.find((o) => o.id === orgId)
      || { id: orgId, name: 'Local', slug: 'local', createdAt: Date.now() };
    const memberships = store.memberships.filter((m) => m.userId === user.id);
    const organizations = store.organizations.filter((org) => memberships.some((m) => m.orgId === org.id));
    return {
      token: 'local',
      user: sanitizeUser(user),
      organization,
      organizations: organizations.length ? organizations : [organization],
      role: 'owner' as const,
    };
  }

  return null;
}

/**
 * Organisations que la boucle serveur surveille : en mode local, celle que
 * l'interface utilise (meme regle que getAuthContext) ; sinon, toutes.
 */
export async function listOrgIdsForBackground(): Promise<string[]> {
  if (process.env.DEMO_MODE === '1') return [];
  const store = await readStore();
  if (process.env.LOCAL_MODE === '1') {
    const lastSession = [...store.sessions].sort((a, b) => b.createdAt - a.createdAt)[0];
    return [process.env.LOCAL_ORG_ID || lastSession?.orgId || store.organizations[0]?.id || 'public'];
  }
  return store.organizations.map((org) => org.id);
}

export async function switchSessionOrganization(req: NextApiRequest, res: NextApiResponse, orgId: string) {
  const cookies = parseCookies(req);
  const token = cookies[SESSION_COOKIE];
  if (!token) throw new Error('Not authenticated');

  const store = await readStore();
  const session = store.sessions.find((s) => s.token === token && s.expiresAt > Date.now());
  if (!session) throw new Error('Session invalide');

  const allowed = store.memberships.some((m) => m.userId === session.userId && m.orgId === orgId);
  if (!allowed) throw new Error('Organisation non autorisée');

  session.orgId = orgId;
  await writeStore(store);

  const user = store.users.find((u) => u.id === session.userId)!;
  const memberships = store.memberships.filter((m) => m.userId === user.id);
  const organizations = store.organizations.filter((org) => memberships.some((m) => m.orgId === org.id));
  const organization = organizations.find((org) => org.id === orgId)!;

  return {
    user: sanitizeUser(user),
    organization,
    organizations,
  };
}

export async function requireAuth(req: NextApiRequest, res: NextApiResponse) {
  const context = await getAuthContext(req);
  if (!context) {
    res.status(401).json({ error: 'Authentication required' });
    return null;
  }
  return context;
}
