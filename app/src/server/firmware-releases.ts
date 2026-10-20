/**
 * Mises a jour de firmware : la derniere version publiee de chaque famille,
 * lue sur GitHub (deux fois par jour au plus), face a celle de chaque mineur.
 * Rien n'est installe : l'application le signale, avec le lien des notes de
 * version.
 *
 * Familles reconnues (octobre 2026) :
 *   - AxeOS officiel (Bitaxe Gamma, GT…) : bitaxeorg/ESP-Miner, « v2.x.y » ;
 *   - firmware NerdQAxe (NerdQAxe++, NerdQX, NerdOctaxe) :
 *     shufps/ESP-Miner-NerdQAxePlus, « v1.x.y », souvent en alpha ou beta.
 * Les autres (SerpentX, ThorOS…) n'ont pas de source publique connue : rien
 * n'est affiche plutot qu'une information fausse.
 */

type Family = { id: 'axeos' | 'nerdqaxe'; repo: string; label: string };

const FAMILIES: Record<Family['id'], Family> = {
  axeos: { id: 'axeos', repo: 'bitaxeorg/ESP-Miner', label: 'AxeOS' },
  nerdqaxe: { id: 'nerdqaxe', repo: 'shufps/ESP-Miner-NerdQAxePlus', label: 'NerdQAxe' },
};

export function familyOf(model?: string, firmware?: string): Family | null {
  const version = (firmware || '').trim();
  const board = (model || '').toUpperCase();
  const nerd = /NERD|OCTAXE|QAXE|\bQX\b/.test(board);
  if (/^v?2\.\d+\.\d+/i.test(version) && !nerd) return FAMILIES.axeos;
  if (/^v?1\.\d+\.\d+/i.test(version) && nerd) return FAMILIES.nerdqaxe;
  return null;
}

type Version = { nums: [number, number, number]; pre: string | null };

/** « v1.1.0-alpha2 » → { nums: [1, 1, 0], pre: 'alpha2' } ; null si illisible. */
export function parseVersion(tag: string): Version | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:[-.]?([a-z]+\d*))?/i.exec(tag.trim());
  if (!match) return null;
  return { nums: [Number(match[1]), Number(match[2]), Number(match[3])], pre: match[4] ? match[4].toLowerCase() : null };
}

const PRE_RANK: Record<string, number> = { alpha: 0, beta: 1, rc: 2 };

/** > 0 si a est plus recente que b. Une version finale passe devant ses alpha et beta. */
export function compareVersions(a: Version, b: Version): number {
  for (let i = 0; i < 3; i++) if (a.nums[i] !== b.nums[i]) return a.nums[i] - b.nums[i];
  if (!a.pre || !b.pre) return (a.pre ? -1 : 0) - (b.pre ? -1 : 0);
  const [, wa = '', na = '0'] = /^([a-z]+)(\d*)$/.exec(a.pre) ?? [];
  const [, wb = '', nb = '0'] = /^([a-z]+)(\d*)$/.exec(b.pre) ?? [];
  if (wa !== wb) return (PRE_RANK[wa] ?? 0) - (PRE_RANK[wb] ?? 0);
  return Number(na || 0) - Number(nb || 0);
}

type Release = { tag: string; url: string; prerelease: boolean };
type RepoReleases = { stable?: Release; pre?: Release };

const CHECK_EVERY_MS = 12 * 60 * 60 * 1000;
const RETRY_AFTER_ERROR_MS = 60 * 60 * 1000;

type Shared = typeof globalThis & { __fmmFirmware?: Map<string, { at: number; ok: boolean; data: RepoReleases }> };
function cache() {
  const shared = globalThis as Shared;
  shared.__fmmFirmware ??= new Map();
  return shared.__fmmFirmware;
}

async function fetchReleases(repo: string): Promise<RepoReleases> {
  const cached = cache().get(repo);
  const now = Date.now();
  if (cached && now - cached.at < (cached.ok ? CHECK_EVERY_MS : RETRY_AFTER_ERROR_MS)) return cached.data;
  try {
    const res = await fetch(`https://api.github.com/repos/${repo}/releases?per_page=20`, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'FindMyMiners' },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) throw new Error(`GitHub ${res.status}`);
    const list = (await res.json()) as Array<{ tag_name?: string; html_url?: string; prerelease?: boolean; draft?: boolean }>;
    const releases = list
      .filter((r) => !r.draft && typeof r.tag_name === 'string' && parseVersion(r.tag_name))
      .map((r) => ({ tag: r.tag_name as string, url: r.html_url || `https://github.com/${repo}/releases`, prerelease: Boolean(r.prerelease) }))
      // La plus recente d'abord, d'apres le numero et non l'ordre de publication.
      .sort((a, b) => compareVersions(parseVersion(b.tag) as Version, parseVersion(a.tag) as Version));
    const data: RepoReleases = { stable: releases.find((r) => !r.prerelease), pre: releases.find((r) => r.prerelease) };
    cache().set(repo, { at: now, ok: true, data });
    return data;
  } catch {
    // Hors ligne ou limite GitHub : on garde l'ancienne reponse, et on reessaie dans une heure.
    const data = cached?.data ?? {};
    cache().set(repo, { at: now, ok: false, data });
    return data;
  }
}

export type FirmwareStatus = {
  current: string;
  family: string;
  /** Version a proposer, s'il y en a une. */
  latest?: string;
  latestUrl?: string;
  /** stable : une version finale plus recente ; test : une alpha ou beta plus recente (pour qui est deja en test). */
  update: 'none' | 'stable' | 'test';
};

export async function firmwareStatuses(miners: Array<{ id: string; model?: string; firmware?: string }>): Promise<Record<string, FirmwareStatus>> {
  const out: Record<string, FirmwareStatus> = {};
  for (const miner of miners) {
    const family = familyOf(miner.model, miner.firmware);
    const current = parseVersion(miner.firmware || '');
    if (!family || !current) continue;
    const releases = await fetchReleases(family.repo);
    const status: FirmwareStatus = { current: miner.firmware as string, family: family.label, update: 'none' };
    const stable = releases.stable && parseVersion(releases.stable.tag);
    const pre = releases.pre && parseVersion(releases.pre.tag);
    if (stable && compareVersions(stable, current) > 0) {
      Object.assign(status, { update: 'stable', latest: releases.stable?.tag, latestUrl: releases.stable?.url });
    } else if (current.pre && pre && compareVersions(pre, current) > 0) {
      // Deja sur une version de test : on signale la suivante.
      Object.assign(status, { update: 'test', latest: releases.pre?.tag, latestUrl: releases.pre?.url });
    }
    out[miner.id] = status;
  }
  return out;
}
