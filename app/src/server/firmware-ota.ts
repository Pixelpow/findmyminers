/**
 * Mise a jour du firmware par le reseau (OTA), un mineur a la fois.
 *
 * AxeOS (bitaxeorg/ESP-Miner) et le firmware NerdQAxe
 * (shufps/ESP-Miner-NerdQAxePlus) recoivent les fichiers par la meme API :
 *   POST /api/system/OTAWWW  www.bin, l'interface web (partition « www », 3 Mio),
 *                            ecrite par le firmware en place, sans redemarrage ;
 *   POST /api/system/OTA     esp-miner.bin, l'application (4 Mio au plus) : le
 *                            mineur valide l'image, puis redemarre dessus.
 * D'ou l'ordre : www.bin d'abord, esp-miner.bin ensuite, puis la version relue
 * en GET apres le redemarrage. Depuis AxeOS v2.15.0, l'interface est incluse
 * dans esp-miner.bin : la release n'a plus de www.bin, et en envoyer un ferait
 * passer le mineur sur une interface « personnalisee ».
 *
 * Le bon fichier, d'apres la carte lue en GET sur /api/system/info :
 *   - AxeOS : un seul esp-miner.bin pour toutes les cartes, a condition que la
 *     carte (boardVersion) et sa puce figurent dans la table de la version
 *     cible (main/device_config.h a ce tag). La carte 800 des premiers GT, par
 *     exemple, n'y est plus depuis v2.13 : refus.
 *   - NerdQAxe : un fichier par carte, esp-miner-<carte>.bin, d'apres
 *     deviceModel (« NerdOCTAXE-γ » : esp-miner-NerdOCTAXE-Gamma.bin), et qui
 *     doit contenir ce nom ; refus si l'OTP du mineur est active (code exige).
 * Avant tout envoi : taille et SHA-256 publies par GitHub, image ESP32-S3,
 * projet et version inscrits dans l'en-tete de l'application. Juste avant
 * l'envoi, le mineur est relu : meme MAC, meme version que confirmee.
 *
 * Firmware derive (SerpentX…) : rien n'est propose ; le remplacer par la
 * version officielle demande un choix explicite. ThorOS (THOR X1) : ni API de
 * mise a jour documentee, ni firmware publie, donc pas d'OTA.
 *
 * Pendant la mise a jour, commandes, poll, alertes « hors ligne » et
 * redemarrage automatique laissent ce mineur tranquille (server/firmware-lock).
 * L'etat des mises a jour vit en memoire : un redemarrage du serveur en plein
 * envoi la laisse inachevee (le journal garde son debut), et le mineur garde
 * son ancienne version tant que l'image n'est pas arrivee entiere.
 */
import crypto from 'crypto';
import http from 'http';
import { httpGetJson } from '@/server/drivers/transport';
import type { MinerNode } from '@/server/miner-config';
import { appendMinerEvent } from '@/server/event-history';
import { isAutotuning } from '@/server/autotune';
import { beginFirmwareUpdate, endFirmwareUpdate } from '@/server/firmware-lock';
import {
  axeosBoards,
  FAMILIES,
  parseVersion,
  pickUpdate,
  releasesOf,
  RETIRED_AXEOS_BOARDS,
  type BoardEntry,
  type Family,
  type Release,
  type ReleaseAsset,
  type RepoReleases,
} from '@/server/firmware-releases';

// La table des cartes vit avec les versions publiees (les pastilles s'en servent aussi).
export { parseBoardTable } from '@/server/firmware-releases';
export type { BoardEntry } from '@/server/firmware-releases';

/** Un texte dans les deux langues de l'interface. */
export type Msg = { fr: string; en: string };
const msg = (fr: string, en: string): Msg => ({ fr, en });

/**
 * Refus ou echec explique, avec le statut HTTP a renvoyer. `advised` : le
 * texte dit deja quoi faire, rien a y ajouter.
 */
export class OtaError extends Error {
  constructor(readonly text: Msg, readonly status = 400, readonly advised = false) {
    super(text.fr);
  }
}

/** Partitions des deux firmwares (partitions.csv) : application 4 Mio, interface 3 Mio. */
const MAX_FIRMWARE_BYTES = 4 * 1024 * 1024;
const MAX_WWW_BYTES = 3 * 1024 * 1024;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const mb = (bytes: number) => `${(bytes / (1024 * 1024)).toFixed(1)} Mo`;
const mbEn = (bytes: number) => `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

/* ------------------------------------------------------------------ */
/*  Ce que dit le mineur                                              */
/* ------------------------------------------------------------------ */

export type DeviceInfo = {
  /** Version de l'application (esp_app_desc), celle que la mise a jour change. */
  version: string;
  /** NerdQAxe ; absent d'AxeOS depuis v2.12. */
  deviceModel?: string;
  /** AxeOS : numero de carte, cle de sa table de cartes. */
  boardVersion?: string;
  asicModel?: string;
  mac?: string;
  /** NerdQAxe : double authentification active (OTA soumis a un code). */
  otp: boolean;
  uptime?: number;
  /** SerpentX : minage alterne sur deux pools, part du pool A en %. */
  dualPoolRatio?: number;
};

function baseUrl(miner: Pick<MinerNode, 'ip' | 'port'>): string {
  // Comme le driver AxeOS : un 4028 herite d'une ancienne configuration ne veut rien dire en HTTP.
  const port = miner.port && miner.port !== 4028 ? miner.port : 80;
  return `http://${miner.ip}:${port}`;
}

async function readDevice(miner: Pick<MinerNode, 'ip' | 'port'>, timeoutMs = 5000): Promise<DeviceInfo | null> {
  const info = await httpGetJson(`${baseUrl(miner)}/api/system/info`, timeoutMs);
  if (!info || typeof info !== 'object') return null;
  const text = (value: unknown) => (typeof value === 'string' ? value.trim() : '');
  const version = text(info.version) || text(info.axeOSVersion);
  if (!version) return null;
  const uptime = Number(info.uptimeSeconds);
  return {
    version,
    deviceModel: text(info.deviceModel) || undefined,
    boardVersion: text(info.boardVersion) || undefined,
    asicModel: text(info.ASICModel) || undefined,
    mac: text(info.macAddr).toLowerCase() || undefined,
    otp: info.otp === true,
    uptime: Number.isFinite(uptime) ? uptime : undefined,
    dualPoolRatio: info.dualEnable === true && Number.isFinite(Number(info.dualRatioA)) ? Number(info.dualRatioA) : undefined,
  };
}

const sameVersion = (a: string, b: string) => a.trim().replace(/^v/i, '').toLowerCase() === b.trim().replace(/^v/i, '').toLowerCase();

/**
 * Famille du firmware, et s'il s'agit d'un derive. NerdQAxe se reconnait a son
 * deviceModel, AxeOS a son numero de carte ; une version qui ne ressemble pas
 * a celles de la famille signale un firmware derive (SerpentX…).
 */
function identify(device: DeviceInfo): { family: Family; fork: boolean; nerdLabel?: string } | null {
  if (device.deviceModel && /^(nerd|q13\d\d)/i.test(device.deviceModel)) {
    return {
      family: FAMILIES.nerdqaxe,
      fork: !/^v1\.\d+\.\d+(\.\d+)?(-[0-9a-z.]+)?$/i.test(device.version),
      // Les fichiers de la release ecrivent « Gamma » la ou la carte dit « γ ».
      nerdLabel: device.deviceModel.replace(/γ/g, 'Gamma'),
    };
  }
  if (device.boardVersion) {
    return { family: FAMILIES.axeos, fork: !/^v2\.\d+\.\d+(-[0-9a-z.]+)?$/i.test(device.version) };
  }
  return null;
}

/* ------------------------------------------------------------------ */
/*  Plan : quoi envoyer, ou pourquoi rien                             */
/* ------------------------------------------------------------------ */

export type OtaFileView = { kind: 'www' | 'firmware'; name: string; size: number; sha256: boolean };

export type OtaPlan = {
  minerId: string;
  /** L'application sait mettre ce type de mineur a jour (sinon : bouton grise, et `reason`). */
  supported: boolean;
  /** Une mise a jour peut partir maintenant. */
  ok: boolean;
  /** Pourquoi rien ne peut partir. */
  reason?: Msg;
  /** Rien a faire : deja dans la derniere version. */
  upToDate?: boolean;
  family?: string;
  /** Carte et puce, telles que lues sur le mineur. */
  board?: string;
  current?: string;
  target?: string;
  kind?: 'stable' | 'test';
  notesUrl?: string;
  /** Dans l'ordre d'envoi. */
  files?: OtaFileView[];
  /** Firmware derive en place : il faut choisir explicitement de le remplacer. */
  fork?: string;
  notes?: Msg[];
  /** Carte qu'AxeOS ne reconnait plus : la derniere version qui la gere, et l'explication en ligne. */
  retiredBoard?: { board: string; lastVersion: string; url: string };
};

type PlannedFile = { kind: 'www' | 'firmware'; asset: ReleaseAsset };
type Prepared = { view: OtaPlan; files: PlannedFile[]; device?: DeviceInfo; nerdModel?: string; release?: Release };

const THOROS_REASON = msg(
  'ThorOS (THOR X1) n’a ni API de mise à jour documentée ni firmware publié : FindMyMiners ne peut pas le mettre à jour sans risque. Passe par l’interface web du THOR.',
  'ThorOS (THOR X1) has no documented update API and no published firmware: FindMyMiners cannot update it safely. Use the THOR’s own web interface.',
);

const GITHUB_DOWN = msg(
  'Versions publiées indisponibles (GitHub injoignable) : réessaie plus tard.',
  'Published versions unavailable (GitHub unreachable): try again later.',
);

/**
 * D'ou le plan tire ses informations. En demonstration, des donnees figees
 * remplacent le mineur, GitHub et la table des cartes : memes regles, sans reseau.
 */
export type PlanSources = {
  readDevice: (miner: MinerNode) => Promise<DeviceInfo | null>;
  releases: (family: Family) => Promise<RepoReleases>;
  boards: (tag: string) => Promise<Map<string, BoardEntry> | null>;
};

const LIVE_SOURCES: PlanSources = { readDevice: (miner) => readDevice(miner), releases: releasesOf, boards: axeosBoards };

/** Le plan d'un mineur d'apres d'autres sources (voir PlanSources). */
export async function planWith(miner: MinerNode, sources: PlanSources): Promise<OtaPlan> {
  return (await prepare(miner, sources)).view;
}

async function prepare(miner: MinerNode, sources: PlanSources = LIVE_SOURCES): Promise<Prepared> {
  const base: OtaPlan = { minerId: miner.id, supported: false, ok: false };
  const refuse = (reason: Msg, extra: Partial<OtaPlan> = {}): Prepared => ({ view: { ...base, ...extra, ok: false, reason }, files: [] });

  if (miner.protocol === 'thoros') return refuse(THOROS_REASON);
  if (miner.protocol !== 'axeos') {
    return refuse(msg('La mise à jour depuis l’application est réservée aux mineurs AxeOS et NerdQAxe.', 'In-app updates are limited to AxeOS and NerdQAxe miners.'));
  }
  if (miner.managedBy === 'agent') {
    return refuse(msg('Ce mineur passe par un agent local : mets-le à jour depuis son interface web.', 'This miner is relayed by a local agent: update it from its web interface.'));
  }
  base.supported = true;

  const device = await sources.readDevice(miner);
  if (!device) return refuse(msg('Le mineur ne répond pas : impossible de lire sa carte et sa version.', 'The miner does not answer: cannot read its board and version.'));
  base.current = device.version;
  // Carte et puce telles que lues ; AxeOS y ajoute sa famille une fois la table de la version cible lue.
  base.board = [device.deviceModel ?? device.boardVersion, device.asicModel].filter(Boolean).join(' · ') || undefined;
  if (miner.mac && device.mac && device.mac !== miner.mac) {
    return refuse(msg(
      `Une autre machine répond à l’adresse ${miner.ip} (MAC ${device.mac}, attendue ${miner.mac}) : laisse l’application remettre les adresses d’aplomb avant toute mise à jour.`,
      `Another machine answers at ${miner.ip} (MAC ${device.mac}, expected ${miner.mac}): let the app sort the addresses out before any update.`,
    ));
  }
  const id = identify(device);
  if (!id) return refuse(msg(`Firmware non reconnu (${device.version}) : aucune mise à jour proposée.`, `Unrecognised firmware (${device.version}): no update offered.`));
  base.family = id.family.label;
  if (id.fork) base.fork = device.version;

  const releases = await sources.releases(id.family);
  let release: Release | undefined;
  let kind: 'stable' | 'test' = 'stable';
  if (id.fork) {
    // Firmware derive : seule la derniere version officielle stable est proposee.
    release = releases.stable;
  } else {
    const current = parseVersion(device.version);
    const update = current ? pickUpdate(current, releases) : null;
    if (!update) {
      if (!releases.stable) return refuse(GITHUB_DOWN);
      return refuse(msg(`Déjà à jour (${device.version}).`, `Already up to date (${device.version}).`), { upToDate: true });
    }
    release = update.release;
    kind = update.kind;
  }
  if (!release) return refuse(GITHUB_DOWN);
  Object.assign(base, { target: release.tag, kind, notesUrl: release.url });

  const notes: Msg[] = [];
  let files: PlannedFile[];
  if (id.family.id === 'axeos') {
    const boards = await sources.boards(release.tag);
    if (!boards) {
      return refuse(msg(
        `Impossible de lire la liste des cartes d’AxeOS ${release.tag} : mise à jour refusée par prudence.`,
        `Cannot read the board list of AxeOS ${release.tag}: update refused as a precaution.`,
      ));
    }
    const entry = device.boardVersion ? boards.get(device.boardVersion) : undefined;
    const asic = device.asicModel?.toUpperCase() ?? '';
    base.board = [entry ? `Bitaxe ${entry.family}` : '', device.boardVersion, device.asicModel].filter(Boolean).join(' · ');
    const retired = device.boardVersion ? RETIRED_AXEOS_BOARDS[device.boardVersion] : undefined;
    if (!entry && retired && device.boardVersion) {
      // Carte connue pour avoir ete abandonnee (800 : developpement du GT) : on dit pourquoi, et jusqu'ou elle va.
      const installed = sameVersion(device.version, retired.lastVersion);
      base.board = [retired.model, device.boardVersion, device.asicModel].filter(Boolean).join(' · ');
      return refuse(msg(
        `Carte ${device.boardVersion} : une carte de développement du ${retired.model}, vendue avant sa version officielle (${retired.replacedBy}). AxeOS ne la reconnaît plus depuis la ${retired.since} : ${retired.lastVersion} est la dernière version qui la prend en charge${installed ? ', c’est celle installée' : ''}. Aucune mise à jour n’est donc proposée. Une version plus récente ne pourrait venir que du vendeur, ou d’un reflash USB en carte ${retired.replacedBy} (non officiel, et qui remet tous les réglages à zéro).`,
        `Board ${device.boardVersion}: a ${retired.model} development board, sold before its official release (${retired.replacedBy}). AxeOS no longer recognises it since ${retired.since}: ${retired.lastVersion} is the last version supporting it${installed ? ', and it is the one installed' : ''}. No update is offered. A newer version could only come from the seller, or from a USB reflash to board ${retired.replacedBy} (unofficial, and it resets every setting).`,
      ), { retiredBoard: { board: device.boardVersion, lastVersion: retired.lastVersion, url: retired.url } });
    }
    if (!entry) {
      return refuse(msg(
        `La carte ${device.boardVersion} n’est pas dans la liste des cartes d’AxeOS ${release.tag} : ce firmware ne la reconnaîtrait pas. Mise à jour refusée ; fais-la depuis l’interface du mineur seulement si son fabricant l’indique.`,
        `Board ${device.boardVersion} is not in the board list of AxeOS ${release.tag}: that firmware would not recognise it. Update refused; only do it from the miner’s own interface if its maker says so.`,
      ));
    }
    if (!asic || !entry.asics.includes(asic)) {
      return refuse(msg(
        `La puce du mineur (${device.asicModel ?? 'inconnue'}) ne correspond pas à celle de la carte ${device.boardVersion} dans AxeOS ${release.tag} (${entry.asics.join(' / ')}) : mise à jour refusée.`,
        `The miner’s chip (${device.asicModel ?? 'unknown'}) does not match board ${device.boardVersion} in AxeOS ${release.tag} (${entry.asics.join(' / ')}): update refused.`,
      ));
    }
    const firmware = release.assets.find((asset) => asset.name === 'esp-miner.bin');
    const www = release.assets.find((asset) => asset.name === 'www.bin');
    if (!firmware) return refuse(msg(`esp-miner.bin manque dans la release ${release.tag}.`, `esp-miner.bin is missing from release ${release.tag}.`));
    files = www ? [{ kind: 'www', asset: www }, { kind: 'firmware', asset: firmware }] : [{ kind: 'firmware', asset: firmware }];
    if (!www) {
      notes.push(msg(
        'Depuis AxeOS v2.15, l’interface web est incluse dans le firmware : seul esp-miner.bin est envoyé.',
        'Since AxeOS v2.15 the web interface is built into the firmware: only esp-miner.bin is sent.',
      ));
    }
  } else {
    base.board = [device.deviceModel, device.asicModel].filter(Boolean).join(' · ');
    if (device.otp) {
      return refuse(msg(
        'Double authentification (OTP) active sur ce mineur : son firmware exige un code à chaque mise à jour. Passe par son interface web.',
        'Two-factor authentication (OTP) is on for this miner: its firmware asks for a code on every update. Use its web interface.',
      ));
    }
    const name = `esp-miner-${id.nerdLabel}.bin`;
    const firmware = release.assets.find((asset) => asset.name === name);
    const www = release.assets.find((asset) => asset.name === 'www.bin');
    if (!firmware) {
      return refuse(msg(
        `La release ${release.tag} n’a pas de fichier ${name} pour la carte ${device.deviceModel} : mise à jour refusée.`,
        `Release ${release.tag} has no ${name} file for board ${device.deviceModel}: update refused.`,
      ));
    }
    if (!www) return refuse(msg(`www.bin manque dans la release ${release.tag} : mise à jour refusée.`, `www.bin is missing from release ${release.tag}: update refused.`));
    files = [{ kind: 'www', asset: www }, { kind: 'firmware', asset: firmware }];
  }

  for (const file of files) {
    const max = file.kind === 'www' ? MAX_WWW_BYTES : MAX_FIRMWARE_BYTES;
    if (!file.asset.size || file.asset.size > max) {
      return refuse(msg(
        `${file.asset.name} (${mb(file.asset.size)}) ne tient pas dans la place prévue sur le mineur (${mb(max)}) : mise à jour refusée.`,
        `${file.asset.name} (${mbEn(file.asset.size)}) does not fit the space on the miner (${mbEn(max)}): update refused.`,
      ));
    }
  }

  if (id.fork) {
    const ratio = device.dualPoolRatio;
    const dual = ratio !== undefined;
    notes.unshift(msg(
      `${device.version} est un firmware dérivé : rien n’est proposé par défaut. Installer ${id.family.label} ${release.tag} officiel remplace ce firmware et ses fonctions propres${dual ? ` (le minage alterné sur deux pools, ${ratio} % / ${100 - (ratio as number)} %, s’arrêtera)` : ''}. Wi-Fi et pools sont en principe conservés, sans garantie.`,
      `${device.version} is a derived firmware: nothing is offered by default. Installing the official ${id.family.label} ${release.tag} replaces it and its own features${dual ? ` (mining alternately on two pools, ${ratio}% / ${100 - (ratio as number)}%, will stop)` : ''}. Wi-Fi and pools are normally kept, with no guarantee.`,
    ));
  }
  if (kind === 'test' || release.prerelease) {
    notes.push(msg(
      `${release.tag} est une version de test (alpha, bêta ou rc) : moins éprouvée qu’une version finale.`,
      `${release.tag} is a test build (alpha, beta or rc): less proven than a final release.`,
    ));
  }

  const view: OtaPlan = {
    ...base,
    ok: true,
    files: files.map((file) => ({ kind: file.kind, name: file.asset.name, size: file.asset.size, sha256: Boolean(file.asset.sha256) })),
    notes,
  };
  return { view, files, device, nerdModel: id.nerdLabel ? device.deviceModel : undefined, release };
}

/* ------------------------------------------------------------------ */
/*  Fichiers : telechargement et verifications                        */
/* ------------------------------------------------------------------ */

const DOWNLOAD_TIMEOUT_MS = 120_000;

async function download(asset: ReleaseAsset, maxBytes: number): Promise<Buffer> {
  let res: Response;
  try {
    res = await fetch(asset.url, {
      headers: { 'User-Agent': 'FindMyMiners', Accept: 'application/octet-stream' },
      redirect: 'follow',
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new OtaError(msg(`Téléchargement de ${asset.name} impossible (${reason}).`, `Could not download ${asset.name} (${reason}).`), 502);
  }
  if (!res.ok) throw new OtaError(msg(`GitHub a répondu ${res.status} pour ${asset.name}.`, `GitHub answered ${res.status} for ${asset.name}.`), 502);
  const declared = Number(res.headers.get('content-length'));
  if (declared > maxBytes) throw new OtaError(msg(`${asset.name} est trop gros (${mb(declared)}).`, `${asset.name} is too large (${mbEn(declared)}).`));
  const data = Buffer.from(await res.arrayBuffer());
  if (data.length > maxBytes) throw new OtaError(msg(`${asset.name} est trop gros (${mb(data.length)}).`, `${asset.name} is too large (${mbEn(data.length)}).`));
  return data;
}

export type AppHeader = { chip: string; project: string; version: string };

const ESP_CHIPS: Record<number, string> = { 0: 'ESP32', 2: 'ESP32-S2', 5: 'ESP32-C3', 9: 'ESP32-S3', 12: 'ESP32-C2', 13: 'ESP32-C6', 16: 'ESP32-H2', 18: 'ESP32-P4' };

/**
 * En-tete d'une image d'application ESP-IDF : esp_image_header_t (octet 0 :
 * 0xE9, octets 12-13 : la puce), puis esp_app_desc_t au debut du premier
 * segment (octet 32 : 0xABCD5432, version a 48, nom du projet a 80).
 */
export function readAppHeader(data: Buffer): AppHeader | null {
  if (data.length < 256 || data[0] !== 0xe9 || data.readUInt32LE(32) !== 0xabcd5432) return null;
  const text = (start: number, length: number) => {
    const raw = data.subarray(start, start + length);
    const end = raw.indexOf(0);
    return raw.subarray(0, end < 0 ? length : end).toString('utf8');
  };
  const chipId = data.readUInt16LE(12);
  return { chip: ESP_CHIPS[chipId] ?? `id ${chipId}`, version: text(48, 32), project: text(80, 32) };
}

function verifyFile(file: PlannedFile, data: Buffer, expect: { tag: string; boardName?: string }): void {
  const { name, size, sha256 } = file.asset;
  if (data.length !== size) {
    throw new OtaError(msg(`${name} : ${data.length} octets reçus au lieu des ${size} annoncés par GitHub.`, `${name}: ${data.length} bytes received instead of the ${size} announced by GitHub.`));
  }
  if (sha256 && crypto.createHash('sha256').update(data).digest('hex') !== sha256) {
    throw new OtaError(msg(`${name} : empreinte SHA-256 différente de celle publiée sur GitHub.`, `${name}: SHA-256 differs from the one published on GitHub.`));
  }
  if (file.kind !== 'firmware') return;
  const app = readAppHeader(data);
  if (!app) throw new OtaError(msg(`${name} n’est pas une image de firmware ESP32 valide.`, `${name} is not a valid ESP32 firmware image.`));
  if (app.chip !== 'ESP32-S3') {
    throw new OtaError(msg(`${name} est construit pour ${app.chip}, pas pour l’ESP32-S3 du mineur.`, `${name} is built for ${app.chip}, not the miner’s ESP32-S3.`));
  }
  if (app.project !== 'esp-miner') {
    throw new OtaError(msg(`${name} est le projet « ${app.project} », pas esp-miner.`, `${name} is project “${app.project}”, not esp-miner.`));
  }
  if (!sameVersion(app.version, expect.tag)) {
    throw new OtaError(msg(`${name} annonce la version ${app.version}, pas ${expect.tag}.`, `${name} says version ${app.version}, not ${expect.tag}.`));
  }
  // Firmware par carte (NerdQAxe) : le nom de la carte est inscrit dans l'image.
  if (expect.boardName && !data.includes(Buffer.from(`${expect.boardName}\0`, 'utf8'))) {
    throw new OtaError(msg(
      `${name} ne mentionne pas la carte ${expect.boardName} : fichier d’une autre carte, refusé.`,
      `${name} does not mention board ${expect.boardName}: file for another board, refused.`,
    ));
  }
}

/* ------------------------------------------------------------------ */
/*  Envoi au mineur                                                   */
/* ------------------------------------------------------------------ */

/** Le mineur efface la partition www avant de lire la suite : il peut se taire plusieurs dizaines de secondes. */
const UPLOAD_IDLE_MS = 90_000;
/** Apres le dernier octet : validation de l'image, puis reponse. */
const RESPONSE_WAIT_MS = 30_000;
const CHUNK_BYTES = 16 * 1024;

class TransferError extends Error {
  constructor(message: string, readonly sentPart: number) {
    super(message);
  }
}

/**
 * POST du fichier brut (application/octet-stream), comme l'interface du
 * mineur. 'dropped' : connexion coupee apres l'envoi complet, le mineur ayant
 * redemarre avant de repondre ; la version relue ensuite tranchera.
 */
function postBinary(url: string, data: Buffer, onProgress: (part: number) => void): Promise<{ status: number; body: string } | 'dropped'> {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    let settled = false;
    let flushed = 0;
    let lastMove = Date.now();
    let allSentAt = 0;
    const done = (error: Error | null, value?: { status: number; body: string } | 'dropped') => {
      if (settled) return;
      settled = true;
      clearInterval(watchdog);
      if (error) reject(error);
      else resolve(value as { status: number; body: string } | 'dropped');
    };
    const lost = (reason: string) => (allSentAt ? done(null, 'dropped') : done(new TransferError(reason, flushed / data.length)));

    const req = http.request(
      {
        hostname: target.hostname,
        port: target.port || 80,
        path: target.pathname,
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': data.length },
        // Une connexion neuve par fichier : le mineur ferme la sienne apres
        // chaque envoi, et une connexion gardee ouverte serait deja morte.
        agent: false,
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => {
          if (body.length < 4096) body += chunk;
        });
        res.on('end', () => done(null, { status: res.statusCode || 0, body }));
        res.on('error', (error) => lost(error.message));
      },
    );
    req.on('error', (error) => lost(error.message));
    const watchdog = setInterval(() => {
      const now = Date.now();
      if (!allSentAt && now - lastMove > UPLOAD_IDLE_MS) {
        req.destroy();
        lost('plus rien ne passe');
      } else if (allSentAt && now - allSentAt > RESPONSE_WAIT_MS) {
        req.destroy();
        done(null, 'dropped');
      }
    }, 1000);

    let offset = 0;
    const pump = () => {
      while (offset < data.length) {
        const chunk = data.subarray(offset, Math.min(offset + CHUNK_BYTES, data.length));
        offset += chunk.length;
        const more = req.write(chunk, () => {
          flushed += chunk.length;
          lastMove = Date.now();
          onProgress(flushed / data.length);
          if (flushed >= data.length) allSentAt = Date.now();
        });
        if (!more) {
          req.once('drain', pump);
          return;
        }
      }
      req.end();
    };
    pump();
  });
}

/** Ce que le mineur a mis dans sa reponse d'erreur (texte, ou JSON d'AxeOS 2.15). */
function deviceSays(body: string): string {
  const text = body.trim();
  try {
    const parsed = JSON.parse(text) as { error?: unknown; message?: unknown };
    const said = parsed.error ?? parsed.message;
    if (typeof said === 'string') return said.slice(0, 160);
  } catch {
    // Texte brut.
  }
  return text.slice(0, 160);
}

/** Attend que le mineur reponde de nouveau (apres l'interface, un firmware recent redemarre). */
async function waitForAnswer(miner: MinerNode, timeoutMs: number): Promise<DeviceInfo> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const info = await readDevice(miner, 4000);
    if (info) return info;
    await sleep(3000);
  }
  throw new OtaError(msg('Le mineur ne répond plus après l’envoi de l’interface.', 'The miner stopped answering after the web interface was sent.'), 504);
}

/** Apres le firmware : redemarrage, puis la version relue en GET. */
const REBOOT_TIMEOUT_MS = 4 * 60 * 1000;

async function waitForVersion(miner: MinerNode, target: string, before: DeviceInfo): Promise<DeviceInfo> {
  const deadline = Date.now() + REBOOT_TIMEOUT_MS;
  let oldAfterReboot = 0;
  // Le mineur repond « rebooting now » puis redemarre une seconde plus tard.
  await sleep(8000);
  while (Date.now() < deadline) {
    const info = await readDevice(miner, 4000);
    if (info) {
      if (before.mac && info.mac && info.mac !== before.mac) {
        throw new OtaError(msg(`Après le redémarrage, une autre machine répond à ${miner.ip} (MAC ${info.mac}).`, `After the reboot, another machine answers at ${miner.ip} (MAC ${info.mac}).`), 502);
      }
      if (sameVersion(info.version, target)) return info;
      // Redemarre (uptime remis a zero) mais toujours dans l'ancienne version : image refusee ou annulee.
      const rebooted = info.uptime !== undefined && before.uptime !== undefined && info.uptime < before.uptime;
      if (rebooted && ++oldAfterReboot >= 2) {
        throw new OtaError(msg(
          `Le mineur a redémarré sur son ancienne version (${info.version}) : il a refusé ou annulé la nouvelle image. Il mine de nouveau ; réessaie plus tard, ou passe par son interface web.`,
          `The miner restarted on its old version (${info.version}): it rejected or rolled back the new image. It is mining again; try later, or use its web interface.`,
        ), 502, true);
      }
    }
    await sleep(4000);
  }
  throw new OtaError(msg(
    `Le mineur n’est pas revenu dans les ${REBOOT_TIMEOUT_MS / 60_000} minutes qui ont suivi l’envoi du firmware.`,
    `The miner did not come back within ${REBOOT_TIMEOUT_MS / 60_000} minutes of the firmware upload.`,
  ), 504);
}

/* ------------------------------------------------------------------ */
/*  Travaux : un seul a la fois                                       */
/* ------------------------------------------------------------------ */

export type OtaStep = 'download' | 'verify' | 'upload-www' | 'upload-firmware' | 'reboot' | 'done' | 'error';

export type OtaJob = {
  minerId: string;
  minerName: string;
  family: string;
  board?: string;
  from: string;
  to: string;
  files: OtaFileView[];
  step: OtaStep;
  /** Part envoyee du fichier en cours, de 0 a 1. */
  progress?: number;
  startedAt: number;
  updatedAt: number;
  finishedAt?: number;
  /** A la fin : ce qui a ete installe, ou la cause de l'echec et quoi faire. */
  result?: Msg;
};

type StoredJob = OtaJob & { orgId: string };

/** Mises a jour en serie : un mineur apres l'autre, arret au premier echec. */
export type SeriesItemStatus = 'pending' | 'running' | 'done' | 'error' | 'skipped';
export type OtaSeriesItem = {
  minerId: string;
  minerName: string;
  from: string;
  to: string;
  status: SeriesItemStatus;
  /** Pour le mineur en cours : son etape, la part envoyee et ses fichiers. */
  step?: OtaStep;
  progress?: number;
  files?: OtaFileView[];
  result?: Msg;
};
export type OtaSeries = {
  startedAt: number;
  finishedAt?: number;
  items: OtaSeriesItem[];
  /** Le mineur dont l'echec a arrete la serie. */
  stoppedBy?: string;
};
type StoredSeries = OtaSeries & { orgId: string };

type Store = { jobs: Map<string, StoredJob>; reserved: string | null; series?: StoredSeries | null };
type Shared = typeof globalThis & { __fmmFirmwareOta?: Store };

function store(): Store {
  const shared = globalThis as Shared;
  shared.__fmmFirmwareOta ??= { jobs: new Map(), reserved: null, series: null };
  return shared.__fmmFirmwareOta;
}

/** Une mise a jour terminee reste visible une heure, le temps de lire son resultat. */
const KEEP_FINISHED_MS = 60 * 60 * 1000;

const keyOf = (orgId: string, minerId: string) => `${orgId}:${minerId}`;
const isRunning = (job: OtaJob) => job.step !== 'done' && job.step !== 'error';

function publicJob(job: StoredJob): OtaJob {
  const { orgId: _orgId, ...rest } = job;
  void _orgId;
  return { ...rest, files: rest.files.map((file) => ({ ...file })) };
}

/** La mise a jour en cours dans tout le serveur, s'il y en a une : jamais deux a la fois. */
export function runningFirmwareJob(): OtaJob | null {
  for (const job of store().jobs.values()) if (isRunning(job)) return publicJob(job);
  return null;
}

/** La derniere mise a jour de ce mineur, en cours ou terminee depuis moins d'une heure. */
export function firmwareJobOf(orgId: string, minerId: string): OtaJob | null {
  const job = store().jobs.get(keyOf(orgId, minerId));
  if (!job) return null;
  if (!isRunning(job) && Date.now() - (job.finishedAt ?? 0) > KEEP_FINISHED_MS) return null;
  return publicJob(job);
}

export async function firmwarePlan(miner: MinerNode, orgId: string): Promise<OtaPlan> {
  const job = store().jobs.get(keyOf(orgId, miner.id));
  // Le mineur est occupe a flasher : on ne le derange pas.
  if (job && isRunning(job)) return { minerId: miner.id, supported: true, ok: false, reason: msg('Mise à jour en cours.', 'Update in progress.') };
  return (await prepare(miner)).view;
}

function setStep(job: StoredJob, step: OtaStep): void {
  job.step = step;
  job.progress = step === 'upload-www' || step === 'upload-firmware' ? 0 : undefined;
  job.updatedAt = Date.now();
}

async function journal(job: StoredJob, outcome: 'start' | 'done' | 'error', reason?: Msg): Promise<void> {
  const change = `${job.from} → ${job.to}`;
  const entry = outcome === 'start'
    ? { type: 'firmware-update', severity: 'info' as const, en: `Firmware update started: ${change}.`, fr: `Mise à jour du firmware lancée : ${change}.` }
    : outcome === 'done'
      ? { type: 'firmware-updated', severity: 'success' as const, en: `Firmware updated: ${change}, version checked after the reboot.`, fr: `Firmware mis à jour : ${change}, version vérifiée après le redémarrage.` }
      : { type: 'firmware-update-failed', severity: 'critical' as const, en: `Firmware update failed (${change}): ${reason?.en ?? ''}`, fr: `Échec de la mise à jour du firmware (${change}) : ${reason?.fr ?? ''}` };
  try {
    await appendMinerEvent({
      ts: Date.now(),
      type: entry.type,
      category: 'action',
      severity: entry.severity,
      minerId: job.minerId,
      minerName: job.minerName,
      message: entry.en,
      metadata: { from: job.from, to: job.to, messageFr: entry.fr },
    }, job.orgId);
  } catch (error) {
    console.warn(`[firmware] journal de ${job.minerName} : ${(error as Error).message}`);
  }
}

/** Ou en est le mineur quand ca casse, et quoi faire. */
type Sent = 'nothing' | 'www' | 'firmware-partial' | 'firmware';

function advice(sent: Sent, job: StoredJob, nerd: boolean): Msg {
  switch (sent) {
    case 'nothing':
      return msg(`Rien n’a été envoyé : le mineur reste en ${job.from}.`, `Nothing was sent: the miner stays on ${job.from}.`);
    case 'www':
      return msg(
        `L’interface (www.bin) a été remplacée, pas le firmware : le mineur reste en ${job.from}. Relance la mise à jour.`,
        `The web interface (www.bin) was replaced, not the firmware: the miner stays on ${job.from}. Run the update again.`,
      );
    case 'firmware-partial':
      return msg(
        `Le nouveau firmware n’a pas été activé : le mineur garde ${job.from}.${nerd ? ' Son firmware coupe le minage pendant l’envoi : redémarre-le s’il ne mine plus.' : ''} Relance la mise à jour.`,
        `The new firmware was not activated: the miner keeps ${job.from}.${nerd ? ' Its firmware stops mining during the upload: restart it if it is not mining.' : ''} Run the update again.`,
      );
    default:
      return msg(
        'Attends quelques minutes, puis vérifie son alimentation et son Wi-Fi. S’il ne revient pas, ouvre son interface web, ou reflashe-le par USB.',
        'Wait a few minutes, then check its power and Wi-Fi. If it does not come back, open its web interface, or reflash it over USB.',
      );
  }
}

async function runJob(job: StoredJob, miner: MinerNode, prepared: Prepared): Promise<void> {
  let sent: Sent = 'nothing';
  try {
    // 1. Telecharger et verifier, avant de toucher au mineur.
    setStep(job, 'download');
    const blobs: Buffer[] = [];
    for (const file of prepared.files) blobs.push(await download(file.asset, file.kind === 'www' ? MAX_WWW_BYTES : MAX_FIRMWARE_BYTES));
    setStep(job, 'verify');
    prepared.files.forEach((file, index) => verifyFile(file, blobs[index], { tag: job.to, boardName: prepared.nerdModel }));

    // 2. Juste avant d'envoyer : la meme machine, toujours dans la version confirmee.
    const before = await readDevice(miner);
    if (!before) throw new OtaError(msg('Le mineur ne répond plus.', 'The miner stopped answering.'), 504);
    if (prepared.device?.mac && before.mac !== prepared.device.mac) {
      throw new OtaError(msg(`Une autre machine répond maintenant à ${miner.ip} (MAC ${before.mac ?? 'inconnue'}).`, `Another machine now answers at ${miner.ip} (MAC ${before.mac ?? 'unknown'}).`), 409);
    }
    if (!sameVersion(before.version, job.from)) {
      throw new OtaError(msg(`Le mineur est passé en ${before.version} entre-temps.`, `The miner moved to ${before.version} in the meantime.`), 409);
    }

    // 3. L'interface d'abord, puis le firmware, qui redemarre le mineur.
    for (const [index, file] of prepared.files.entries()) {
      setStep(job, file.kind === 'www' ? 'upload-www' : 'upload-firmware');
      if (file.kind === 'firmware') sent = 'firmware-partial';
      let outcome: { status: number; body: string } | 'dropped';
      try {
        outcome = await postBinary(`${baseUrl(miner)}${file.kind === 'www' ? '/api/system/OTAWWW' : '/api/system/OTA'}`, blobs[index], (part) => {
          job.progress = part;
          job.updatedAt = Date.now();
        });
      } catch (error) {
        const part = error instanceof TransferError ? Math.round(error.sentPart * 100) : 0;
        const reason = (error as Error).message;
        throw new OtaError(msg(`Envoi de ${file.asset.name} interrompu à ${part} % (${reason}).`, `Upload of ${file.asset.name} interrupted at ${part}% (${reason}).`), 502);
      }
      if (outcome !== 'dropped' && (outcome.status < 200 || outcome.status >= 300)) {
        const said = deviceSays(outcome.body);
        const auth = outcome.status === 401 ? msg(' : authentification exigée', ': authentication required') : msg('', '');
        throw new OtaError(msg(
          `Le mineur a refusé ${file.asset.name} (HTTP ${outcome.status}${said ? ` « ${said} »` : ''})${auth.fr}.`,
          `The miner rejected ${file.asset.name} (HTTP ${outcome.status}${said ? ` “${said}”` : ''})${auth.en}.`,
        ), 502);
      }
      if (file.kind === 'www') {
        sent = 'www';
        await waitForAnswer(miner, 90_000);
      } else {
        sent = 'firmware';
      }
    }

    // 4. Redemarrage, puis la nouvelle version relue en GET.
    setStep(job, 'reboot');
    await waitForVersion(miner, job.to, before);
    job.result = msg(`${job.to} installée : le mineur a redémarré dessus.`, `${job.to} installed: the miner restarted on it.`);
    setStep(job, 'done');
    job.finishedAt = Date.now();
    await journal(job, 'done');
  } catch (error) {
    const reason = error instanceof OtaError
      ? error.text
      : msg(`Erreur inattendue : ${(error as Error).message}`, `Unexpected error: ${(error as Error).message}`);
    const next = error instanceof OtaError && error.advised ? null : advice(sent, job, job.family === FAMILIES.nerdqaxe.label);
    job.result = next ? msg(`${reason.fr} ${next.fr}`, `${reason.en} ${next.en}`) : reason;
    setStep(job, 'error');
    job.finishedAt = Date.now();
    await journal(job, 'error', job.result);
  } finally {
    endFirmwareUpdate(job.orgId, job.minerId);
  }
}

/**
 * Lance la mise a jour confirmee par l'utilisateur : `current` et `target`
 * sont les versions qu'il a vues. Le plan est refait avec le mineur ; s'il a
 * change entre-temps, rien ne part.
 */
export async function startFirmwareUpdate(args: {
  miner: MinerNode;
  orgId: string;
  current: string;
  target: string;
  allowFork: boolean;
}): Promise<OtaJob> {
  const s = store();
  assertIdle(s);
  // Reserve tout de suite : deux clics rapproches ne lancent pas deux mises a jour.
  s.reserved = args.miner.id;
  try {
    const prepared = await confirmedPlan(args.miner, args.orgId, args.current, args.target, args.allowFork);
    const { job } = await launch(args.miner, args.orgId, prepared);
    return publicJob(job);
  } finally {
    s.reserved = null;
  }
}

/** Une mise a jour, ou une serie, tourne deja : rien d'autre ne part. */
function assertIdle(s: Store): void {
  const running = runningFirmwareJob();
  const series = s.series && !s.series.finishedAt ? s.series : null;
  if (!running && !s.reserved && !series) return;
  const name = running?.minerName ?? '';
  throw new OtaError(series && !running
    ? msg('Une série de mises à jour est en cours : une seule chose à la fois.', 'A series of updates is running: one thing at a time.')
    : msg(
      `Une mise à jour est déjà en cours${name ? ` (${name})` : ''} : une seule à la fois.`,
      `An update is already running${name ? ` (${name})` : ''}: one at a time.`,
    ), 409);
}

/** Le plan refait avec le mineur, tel que l'utilisateur l'a confirme ; sinon, rien ne part. */
async function confirmedPlan(miner: MinerNode, orgId: string, current: string, target: string, allowFork: boolean): Promise<Prepared> {
  if (isAutotuning(orgId, miner.id)) {
    throw new OtaError(msg('Un réglage auto tourne sur ce mineur : attends sa fin.', 'An auto-tune is running on this miner: wait for it to finish.'), 409);
  }
  const prepared = await prepare(miner);
  const plan = prepared.view;
  if (!plan.ok || !plan.target || !plan.current) {
    throw new OtaError(plan.reason ?? msg('Mise à jour impossible.', 'Update not possible.'), plan.supported ? 409 : 400);
  }
  if (!sameVersion(plan.current, current) || !sameVersion(plan.target, target)) {
    throw new OtaError(msg(
      `Le mineur ou la version proposée a changé (${plan.current} → ${plan.target}) : vérifie puis relance.`,
      `The miner or the offered version changed (${plan.current} → ${plan.target}): check, then start again.`,
    ), 409);
  }
  if (plan.fork && !allowFork) {
    throw new OtaError(msg(`${plan.fork} est un firmware dérivé : confirme explicitement son remplacement.`, `${plan.fork} is a derived firmware: confirm its replacement explicitly.`));
  }
  return prepared;
}

/** Cree le travail et le lance ; `finished` se resout a la fin, reussie ou non. */
async function launch(miner: MinerNode, orgId: string, prepared: Prepared): Promise<{ job: StoredJob; finished: Promise<void> }> {
  const plan = prepared.view;
  const now = Date.now();
  const job: StoredJob = {
    orgId,
    minerId: miner.id,
    minerName: miner.name,
    family: plan.family ?? '',
    board: plan.board,
    from: plan.current ?? '',
    to: plan.target ?? '',
    files: plan.files ?? [],
    step: 'download',
    startedAt: now,
    updatedAt: now,
  };
  store().jobs.set(keyOf(orgId, miner.id), job);
  beginFirmwareUpdate(orgId, miner.id);
  await journal(job, 'start');
  return { job, finished: runJob(job, miner, prepared) };
}

/* ------------------------------------------------------------------ */
/*  Mises a jour en serie                                             */
/* ------------------------------------------------------------------ */

const SERIES_MAX = 20;
/** Entre deux mineurs : le temps que le precedent reprenne et que le reseau se calme. */
const SERIES_GAP_MS = 5_000;

function publicSeries(series: StoredSeries): OtaSeries {
  const { orgId, ...rest } = series;
  return {
    ...rest,
    items: rest.items.map((item) => {
      if (item.status !== 'running') return { ...item };
      const job = store().jobs.get(keyOf(orgId, item.minerId));
      return { ...item, step: job?.step, progress: job?.progress, files: job?.files };
    }),
  };
}

/** La serie en cours, ou la derniere, terminee depuis moins d'une heure. */
export function firmwareSeriesOf(orgId: string): OtaSeries | null {
  const series = store().series;
  if (!series || series.orgId !== orgId) return null;
  if (series.finishedAt && Date.now() - series.finishedAt > KEEP_FINISHED_MS) return null;
  return publicSeries(series);
}

/**
 * Lance une serie confirmee d'un seul geste : chaque mineur est verifie avant
 * le premier envoi (versions vues par l'utilisateur, carte, fichiers), puis
 * mis a jour l'un apres l'autre. Le premier echec arrete tout : les suivants
 * ne sont pas touches. Les firmwares derives n'y entrent pas (choix explicite,
 * un par un, depuis leur fiche).
 */
export async function startFirmwareSeries(args: {
  orgId: string;
  entries: Array<{ miner: MinerNode; current: string; target: string }>;
}): Promise<OtaSeries> {
  const { orgId, entries } = args;
  if (!entries.length) throw new OtaError(msg('Aucun mineur choisi.', 'No miner selected.'));
  if (entries.length > SERIES_MAX) throw new OtaError(msg(`Pas plus de ${SERIES_MAX} mineurs par série.`, `No more than ${SERIES_MAX} miners per series.`));
  if (new Set(entries.map((entry) => entry.miner.id)).size !== entries.length) {
    throw new OtaError(msg('Un mineur figure deux fois dans la série.', 'A miner appears twice in the series.'));
  }
  const s = store();
  assertIdle(s);
  s.reserved = 'series';
  try {
    const checked: Prepared[] = [];
    for (const entry of entries) {
      try {
        checked.push(await confirmedPlan(entry.miner, orgId, entry.current, entry.target, false));
      } catch (error) {
        if (!(error instanceof OtaError)) throw error;
        throw new OtaError(msg(`${entry.miner.name} : ${error.text.fr}`, `${entry.miner.name}: ${error.text.en}`), error.status);
      }
    }
    const series: StoredSeries = {
      orgId,
      startedAt: Date.now(),
      items: entries.map((entry, index) => ({
        minerId: entry.miner.id,
        minerName: entry.miner.name,
        from: checked[index].view.current ?? entry.current,
        to: checked[index].view.target ?? entry.target,
        status: 'pending',
      })),
    };
    s.series = series;
    void runSeries(series, entries.map((entry) => entry.miner));
    return publicSeries(series);
  } finally {
    s.reserved = null;
  }
}

async function runSeries(series: StoredSeries, miners: MinerNode[]): Promise<void> {
  try {
    for (const [index, item] of series.items.entries()) {
      if (index > 0) await sleep(SERIES_GAP_MS);
      item.status = 'running';
      try {
        // Relu juste avant son tour : il a pu changer depuis la confirmation.
        const prepared = await confirmedPlan(miners[index], series.orgId, item.from, item.to, false);
        const { job, finished } = await launch(miners[index], series.orgId, prepared);
        await finished;
        item.status = job.step === 'done' ? 'done' : 'error';
        item.result = job.result;
      } catch (error) {
        item.status = 'error';
        item.result = error instanceof OtaError
          ? msg(`${error.text.fr} Rien n’a été envoyé à ce mineur.`, `${error.text.en} Nothing was sent to this miner.`)
          : msg(`Erreur inattendue : ${(error as Error).message}`, `Unexpected error: ${(error as Error).message}`);
      }
      if (item.status === 'error') break;
    }
  } finally {
    const failed = series.items.find((item) => item.status === 'error');
    if (failed) {
      series.stoppedBy = failed.minerName;
      for (const item of series.items) if (item.status === 'pending') item.status = 'skipped';
    }
    series.finishedAt = Date.now();
  }
}
