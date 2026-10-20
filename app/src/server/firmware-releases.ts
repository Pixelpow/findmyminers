/**
 * Mises a jour de firmware : la derniere version publiee de chaque famille,
 * lue sur GitHub (deux fois par jour au plus), face a celle de chaque mineur.
 * L'application le signale, avec le lien des notes de version ; l'installation,
 * sur demande et un mineur a la fois, est dans server/firmware-ota.
 *
 * Familles reconnues (octobre 2026) :
 *   - AxeOS officiel (Bitaxe Gamma, GT…) : bitaxeorg/ESP-Miner, « v2.x.y » ;
 *   - firmware NerdQAxe (NerdQAxe++, NerdQX, NerdOctaxe) :
 *     shufps/ESP-Miner-NerdQAxePlus, « v1.x.y » ou « v1.x.y.z », souvent en
 *     alpha ou beta.
 * Les autres (SerpentX, ThorOS…) n'ont pas de source publique connue : rien
 * n'est affiche plutot qu'une information fausse.
 */

export type Family = { id: 'axeos' | 'nerdqaxe'; repo: string; label: string };

export const FAMILIES: Record<Family['id'], Family> = {
  axeos: { id: 'axeos', repo: 'bitaxeorg/ESP-Miner', label: 'AxeOS' },
  nerdqaxe: { id: 'nerdqaxe', repo: 'shufps/ESP-Miner-NerdQAxePlus', label: 'NerdQAxe' },
};

export function familyOf(model?: string, firmware?: string): Family | null {
  const version = (firmware || '').trim();
  const board = (model || '').toUpperCase();
  const nerd = /NERD|OCTAXE|QAXE|\bQX\b|\bQ137\d\b/.test(board);
  if (/^v?2\.\d+\.\d+/i.test(version) && !nerd) return FAMILIES.axeos;
  if (/^v?1\.\d+\.\d+/i.test(version) && nerd) return FAMILIES.nerdqaxe;
  return null;
}

type Version = { nums: number[]; pre: string | null };

/**
 * « v1.1.0-alpha2 » → { nums: [1, 1, 0, 0], pre: 'alpha2' } ; null si illisible.
 * NerdQAxe numerote aussi ses correctifs sur quatre chiffres (« v1.1.0.1 »), et
 * marque « -LTS » des versions suivies, qui ne sont pas des versions de test.
 */
export function parseVersion(tag: string): Version | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:\.(\d+))?(?:[-.]?([a-z]+\d*))?/i.exec(tag.trim());
  if (!match) return null;
  const suffix = match[5] ? match[5].toLowerCase() : null;
  return {
    nums: [Number(match[1]), Number(match[2]), Number(match[3]), Number(match[4] ?? 0)],
    pre: suffix === 'lts' ? null : suffix,
  };
}

const PRE_RANK: Record<string, number> = { alpha: 0, beta: 1, rc: 2 };

/** > 0 si a est plus recente que b. Une version finale passe devant ses alpha et beta. */
export function compareVersions(a: Version, b: Version): number {
  for (let i = 0; i < 4; i++) if (a.nums[i] !== b.nums[i]) return a.nums[i] - b.nums[i];
  if (!a.pre || !b.pre) return (a.pre ? -1 : 0) - (b.pre ? -1 : 0);
  const [, wa = '', na = '0'] = /^([a-z]+)(\d*)$/.exec(a.pre) ?? [];
  const [, wb = '', nb = '0'] = /^([a-z]+)(\d*)$/.exec(b.pre) ?? [];
  if (wa !== wb) return (PRE_RANK[wa] ?? 0) - (PRE_RANK[wb] ?? 0);
  return Number(na || 0) - Number(nb || 0);
}

/** Fichier joint a une release ; `sha256` quand GitHub publie l'empreinte. */
export type ReleaseAsset = { name: string; size: number; sha256?: string; url: string };
export type Release = { tag: string; url: string; prerelease: boolean; assets: ReleaseAsset[] };
export type RepoReleases = { stable?: Release; pre?: Release };

const CHECK_EVERY_MS = 12 * 60 * 60 * 1000;
const RETRY_AFTER_ERROR_MS = 60 * 60 * 1000;

type Shared = typeof globalThis & { __fmmFirmware?: Map<string, { at: number; ok: boolean; data: RepoReleases }> };
function cache() {
  const shared = globalThis as Shared;
  shared.__fmmFirmware ??= new Map();
  return shared.__fmmFirmware;
}

type GithubRelease = {
  tag_name?: string;
  html_url?: string;
  prerelease?: boolean;
  draft?: boolean;
  assets?: Array<{ name?: string; size?: number; digest?: string | null; browser_download_url?: string }>;
};

function assetsOf(release: GithubRelease): ReleaseAsset[] {
  return (release.assets ?? [])
    .filter((asset) => typeof asset.name === 'string' && typeof asset.browser_download_url === 'string')
    .map((asset) => ({
      name: asset.name as string,
      size: Number(asset.size) || 0,
      sha256: /^sha256:([0-9a-f]{64})$/i.exec(asset.digest ?? '')?.[1]?.toLowerCase(),
      url: asset.browser_download_url as string,
    }));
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
    const list = (await res.json()) as GithubRelease[];
    const releases: Release[] = list
      .filter((r) => !r.draft && typeof r.tag_name === 'string' && parseVersion(r.tag_name))
      .map((r) => ({ tag: r.tag_name as string, url: r.html_url || `https://github.com/${repo}/releases`, prerelease: Boolean(r.prerelease), assets: assetsOf(r) }))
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

/** Dernieres versions publiees d'une famille (cache de 12 h). */
export function releasesOf(family: Family): Promise<RepoReleases> {
  return fetchReleases(family.repo);
}

/* ---------- cartes reconnues par une version d'AxeOS ---------- */

export type BoardEntry = { family: string; asics: string[] };

/**
 * Table des cartes de main/device_config.h : numero de carte → famille
 * (« Gamma », « GammaTurbo »…) et puce(s). Null si le format n'est plus reconnu.
 */
export function parseBoardTable(source: string): Map<string, BoardEntry> | null {
  const asics = new Map<string, string[]>();
  for (const match of source.matchAll(/static const AsicConfig\s+(\w+)\s*=\s*\{[^}]*?\.name\s*=\s*"([^"]+)"/g)) {
    asics.set(match[1], match[2].toUpperCase().split('/'));
  }
  const families = new Map<string, BoardEntry>();
  for (const match of source.matchAll(/static const FamilyConfig\s+(\w+)\s*=\s*\{[^}]*?\.name\s*=\s*"([^"]+)"[^}]*?\.asic\s*=\s*(\w+)/g)) {
    families.set(match[1], { family: match[2], asics: asics.get(match[3]) ?? [] });
  }
  const boards = new Map<string, BoardEntry>();
  for (const match of source.matchAll(/\.board_version\s*=\s*"([^"]+)"\s*,\s*\.family\s*=\s*(\w+)/g)) {
    const family = families.get(match[2]);
    if (family) boards.set(match[1], family);
  }
  return boards.size ? boards : null;
}

const boardTables = new Map<string, Promise<Map<string, BoardEntry> | null>>();

/** Cartes que connait AxeOS a ce tag, lues une fois sur GitHub. */
export function axeosBoards(tag: string): Promise<Map<string, BoardEntry> | null> {
  let pending = boardTables.get(tag);
  if (!pending) {
    pending = fetch(`https://raw.githubusercontent.com/${FAMILIES.axeos.repo}/${encodeURIComponent(tag)}/main/device_config.h`, {
      headers: { 'User-Agent': 'FindMyMiners' },
      signal: AbortSignal.timeout(10_000),
    })
      .then(async (res) => (res.ok ? parseBoardTable(await res.text()) : null))
      .catch(() => null)
      .then((table) => {
        // Un echec (hors ligne) se retente a la demande suivante.
        if (!table) boardTables.delete(tag);
        return table;
      });
    boardTables.set(tag, pending);
  }
  return pending;
}

/**
 * Cartes qu'AxeOS a cesse de reconnaitre, et la derniere version qui les gere.
 * 800 : carte de developpement du Bitaxe GT, vendue avant sa version publiee
 * (801) ; ESP-Miner l'a renommee 801 le 2026-01-03 (PR #1479) et ne la prend
 * pas en charge (tickets #1499, #1521).
 */
export const RETIRED_AXEOS_BOARDS: Record<string, { model: string; replacedBy: string; lastVersion: string; since: string; url: string }> = {
  '800': { model: 'Bitaxe GT', replacedBy: '801', lastVersion: 'v2.12.0', since: 'v2.12.1', url: 'https://github.com/bitaxeorg/ESP-Miner/issues/1521' },
};

/** D'ou viennent versions et cartes (en demonstration : des donnees figees). */
export type StatusSources = {
  releases: (family: Family) => Promise<RepoReleases>;
  boards: (tag: string) => Promise<Map<string, BoardEntry> | null>;
};

const LIVE_SOURCES: StatusSources = { releases: releasesOf, boards: axeosBoards };

/** La version cible reconnait-elle cette carte ? Sans table lisible, on ne bloque pas ici : le plan refusera. */
async function boardSupported(board: string, tag: string, sources: StatusSources): Promise<boolean> {
  if (RETIRED_AXEOS_BOARDS[board]) return false;
  const table = await sources.boards(tag);
  return !table || table.has(board);
}

/**
 * La version a proposer : une version finale plus recente ; sinon, pour qui
 * est deja sur une version de test, la version de test suivante.
 */
export function pickUpdate(current: Version, releases: RepoReleases): { release: Release; kind: 'stable' | 'test' } | null {
  const stable = releases.stable && parseVersion(releases.stable.tag);
  if (releases.stable && stable && compareVersions(stable, current) > 0) return { release: releases.stable, kind: 'stable' };
  const pre = releases.pre && parseVersion(releases.pre.tag);
  if (releases.pre && current.pre && pre && compareVersions(pre, current) > 0) return { release: releases.pre, kind: 'test' };
  return null;
}

export type FirmwareStatus = {
  current: string;
  family: string;
  /** Version a proposer, s'il y en a une. */
  latest?: string;
  latestUrl?: string;
  /** stable : une version finale plus recente ; test : une alpha ou beta plus recente (pour qui est deja en test). */
  update: 'none' | 'stable' | 'test';
  /** Une version plus recente existe, mais elle ne reconnait pas la carte du mineur : rien n'est propose. */
  blocked?: 'board';
};

export async function firmwareStatuses(
  miners: Array<{ id: string; model?: string; firmware?: string; boardVersion?: string }>,
  sources: StatusSources = LIVE_SOURCES,
): Promise<Record<string, FirmwareStatus>> {
  const out: Record<string, FirmwareStatus> = {};
  for (const miner of miners) {
    const family = familyOf(miner.model, miner.firmware);
    const current = parseVersion(miner.firmware || '');
    if (!family || !current) continue;
    const base = { current: miner.firmware as string, family: family.label };
    const update = pickUpdate(current, await sources.releases(family));
    if (update && family.id === 'axeos' && miner.boardVersion && !(await boardSupported(miner.boardVersion, update.release.tag, sources))) {
      out[miner.id] = { ...base, update: 'none', blocked: 'board' };
    } else {
      out[miner.id] = update
        ? { ...base, update: update.kind, latest: update.release.tag, latestUrl: update.release.url }
        : { ...base, update: 'none' };
    }
  }
  return out;
}
