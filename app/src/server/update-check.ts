/**
 * Avis de mise à jour.
 *
 * Côté serveur central : la personne qui l'administre publie une version
 * (numéro, notes, lien de téléchargement), gardée dans data/release.json et
 * servie à tous par GET /api/app/latest.
 *   { version, notes, url, publishedAt }
 *
 * Côté appli de la maison : toutes les six heures, elle demande la dernière
 * version publiée, au serveur auquel elle est reliée, ou à défaut à l'adresse
 * UPDATE_FEED_URL. Rien n'est téléchargé ni installé tout seul : l'appli se
 * contente de dire qu'une version plus récente existe.
 */
import fs from 'fs';
import path from 'path';
import { compareVersions, normaliseVersion } from '@/lib/version';
import { readCloudLink } from '@/server/cloud-link';

const DATA_DIR = path.join(process.cwd(), 'data');
const RELEASE_FILE = path.join(DATA_DIR, 'release.json');
const CHECK_EVERY_MS = 6 * 3_600_000;
const RETRY_AFTER_FAILURE_MS = 3_600_000;
const NOTES_MAX = 4000;

export type Release = { version: string; notes: string; url: string; publishedAt: number };

let currentVersion: string | null = null;

/** Version installée, lue une fois dans package.json. */
export function installedVersion(): string {
  if (currentVersion) return currentVersion;
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'package.json'), 'utf8')) as { version?: string };
    currentVersion = normaliseVersion(pkg.version || '') || '0.0.0';
  } catch {
    currentVersion = '0.0.0';
  }
  return currentVersion;
}

/** Valide et nettoie une version à publier, ou lue ailleurs. Null si elle est inutilisable. */
export function sanitiseRelease(raw: unknown): Release | null {
  if (!raw || typeof raw !== 'object') return null;
  const input = raw as Record<string, unknown>;
  const version = typeof input.version === 'string' ? normaliseVersion(input.version) : null;
  if (!version) return null;
  let url = '';
  if (typeof input.url === 'string' && input.url.trim()) {
    try {
      const parsed = new URL(input.url.trim());
      // Un lien de téléchargement ne peut être qu'en HTTPS.
      if (parsed.protocol !== 'https:') return null;
      url = parsed.toString();
    } catch {
      return null;
    }
  }
  const notes = typeof input.notes === 'string' ? input.notes.replace(/\r\n/g, '\n').slice(0, NOTES_MAX).trim() : '';
  const publishedAt = typeof input.publishedAt === 'number' && Number.isFinite(input.publishedAt) ? input.publishedAt : Date.now();
  return { version, notes, url, publishedAt };
}

/* ---------- Serveur central : la version publiée ---------- */

export function readPublishedRelease(): Release | null {
  try {
    return sanitiseRelease(JSON.parse(fs.readFileSync(RELEASE_FILE, 'utf8')));
  } catch {
    return null;
  }
}

export function publishRelease(raw: unknown): Release {
  const release = sanitiseRelease({ ...(raw as object), publishedAt: Date.now() });
  if (!release) throw new Error('Version illisible : un numéro comme 0.2.0 et, s’il y a un lien, une adresse en https://.');
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = `${RELEASE_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(release, null, 2));
  fs.renameSync(tmp, RELEASE_FILE);
  return release;
}

/** Qui peut publier : les adresses listées dans ADMIN_EMAILS (séparées par des virgules). */
export function canPublish(email: string | undefined): boolean {
  if (process.env.LOCAL_MODE === '1' || process.env.DEMO_MODE === '1' || !email) return false;
  const admins = (process.env.ADMIN_EMAILS || '').split(',').map((entry) => entry.trim().toLowerCase()).filter(Boolean);
  return admins.includes(email.toLowerCase());
}

/* ---------- Appli : y a-t-il plus récent ? ---------- */

let cached: { at: number; ok: boolean; release: Release | null } | null = null;

/** D'où lire la dernière version : le serveur relié, sinon UPDATE_FEED_URL, sinon nulle part. */
function feedUrl(): string | null {
  if (process.env.UPDATE_CHECK === '0') return null;
  const link = process.env.LOCAL_MODE === '1' ? readCloudLink() : null;
  if (link) return `${link.url}/api/app/latest`;
  return process.env.UPDATE_FEED_URL || null;
}

async function fetchLatest(): Promise<Release | null> {
  // Le serveur central connaît sa propre publication sans passer par le réseau.
  if (process.env.LOCAL_MODE !== '1' && !process.env.UPDATE_FEED_URL) return readPublishedRelease();
  const url = feedUrl();
  if (!url) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const response = await fetch(url, { signal: controller.signal, headers: { Accept: 'application/json' } });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`réponse ${response.status}`);
    return sanitiseRelease(await response.json());
  } finally {
    clearTimeout(timer);
  }
}

export type UpdateStatus = { current: string; latest: Release | null; updateAvailable: boolean; checkedAt: number | null };

/** État des mises à jour, avec un cache de six heures (une heure après un échec). */
export async function updateStatus(force = false): Promise<UpdateStatus> {
  const current = installedVersion();
  const now = Date.now();
  const fresh = cached && now - cached.at < (cached.ok ? CHECK_EVERY_MS : RETRY_AFTER_FAILURE_MS);
  if (!fresh || force) {
    try {
      cached = { at: now, ok: true, release: await fetchLatest() };
    } catch (error) {
      console.warn(`[mise à jour] vérification impossible : ${(error as Error).message}`);
      cached = { at: now, ok: false, release: cached?.release ?? null };
    }
  }
  const latest = cached?.release ?? null;
  return { current, latest, updateAvailable: Boolean(latest && compareVersions(latest.version, current) > 0), checkedAt: cached?.at ?? null };
}

/** À appeler après une publication : le serveur central voit sa nouvelle version tout de suite. */
export function forgetUpdateCache(): void {
  cached = null;
}
