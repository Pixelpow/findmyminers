/**
 * Fiches par MODELE de mineur (client + serveur).
 *
 * Les paliers par puce (lib/overclock) ignorent ce qui change d'une carte a
 * l'autre : le nombre de puces, l'alimentation livree, le refroidissement.
 * Une Gamma (1 puce, 5 V) et un NerdOctaxe (8 puces, 12 V 18 A) partagent le
 * BM1370 mais pas leurs limites. Chaque fiche donne donc :
 *   - le reglage d'usine et quatre paliers prets a l'emploi ;
 *   - les bornes du banc d'essai automatique (server/autotune) ;
 *   - la puissance a ne pas depasser, tiree de l'alimentation d'origine ;
 *   - les temperatures maximales de la puce et du regulateur ;
 *   - les sources.
 *
 * Valeurs relevees en octobre 2026 (guides constructeurs et bancs d'essai de
 * la communaute, voir `sources`). Le rendement reel depend surtout du
 * refroidissement : sur un meme Gamma a 525 MHz / 1150 mV, Plebbase mesure
 * de 9 a 18 J/TH selon le dissipateur. D'ou le banc d'essai, qui mesure SA
 * machine au lieu de croire un tableau.
 */
import type { ChipFamily, OcTier } from '@/lib/overclock';

export type MinerModelId = 'gamma' | 'gt' | 'nerdqaxe-pp' | 'nerdqx' | 'nerdoctaxe' | 'thor-x1';

export type TunePoint = { freqMHz: number; coreVoltageMV: number };

export type MinerModelSpec = {
  id: MinerModelId;
  label: string;
  chip: ChipFamily;
  chips: number;
  /** Reglage d'usine. */
  stock: TunePoint;
  /** Paliers prets a l'emploi, sans test. */
  tiers: Record<OcTier, TunePoint>;
  /** Bornes et pas du banc d'essai. */
  search: { freqMin: number; freqMax: number; freqStep: number; voltMin: number; voltMax: number; voltStep: number };
  /** Puissance a ne pas depasser par defaut (W), d'apres l'alimentation d'origine. */
  powerLimitW: number;
  /** Plafond absolu que l'utilisateur peut saisir (alimentation renforcee). */
  powerCeilingW: number;
  powerNote: string;
  powerNoteEn: string;
  /** Temperature max de la puce pendant un test (°C). */
  asicMaxC: number;
  /** Temperature max du regulateur de tension, quand le firmware la publie. */
  vrMaxC?: number;
  /** Le firmware redemarre a chaque changement (ThorOS) : stabilisation plus longue. */
  rebootsOnChange?: boolean;
  note?: string;
  noteEn?: string;
  sources: Array<{ label: string; url: string }>;
};

const SRC = {
  plebbaseGamma: { label: 'Plebbase — banc d’essai Gamma, 12 refroidissements', url: 'https://plebbase.com/research/naked-lama-um-gamma-i-mean-bitaxe-gamma-61' },
  dcentralGuide: { label: 'D-Central — guide d’overclock Bitaxe', url: 'https://d-central.tech/the-complete-bitaxe-overclocking-guide-from-1-2-th-s-to-2-th-s/' },
  solomining: { label: 'Solomining.de — réglage fin', url: 'https://solomining.de/en/pages/fine-tuning' },
  dcentralGt: { label: 'D-Central — Bitaxe GT', url: 'https://d-central.tech/manuals/bitaxe-gt-setup-guide/' },
  powerminingQaxe: { label: 'Power Mining — overclock du NerdQAxe++', url: 'https://powermining.io/blogs/news/a-simple-guide-to-overclocking-a-nerdqaxe' },
  solosatoshiQaxe: { label: 'Solo Satoshi — NerdQAxe++ Rev 6.1', url: 'https://www.solosatoshi.com/a-new-nerdqaxe-model-is-released-the-new-standard/' },
  nerdminers: { label: 'NerdMiners — NerdQX', url: 'https://www.nerdminers.org/' },
  asicMinerValueQx: { label: 'AsicMinerValue — NerdQX', url: 'https://www.asicminervalue.com/miners/nerdminer/nerdqx' },
  dcentralOctaxe: { label: 'D-Central — NerdOctaxe Gamma', url: 'https://d-central.tech/manuals/nerdoctaxe-gamma-setup-guide/' },
  dcentralHammer: { label: 'D-Central — Hammer / THOR X1', url: 'https://d-central.tech/hammer-miner/' },
  benchmark: { label: 'bitaxe-hashrate-benchmark — méthode de mesure', url: 'https://github.com/mrv777/bitaxe-hashrate-benchmark' },
};

/** Pas du banc d'essai pour le BM1370 : ceux de l'outil de la communaute. */
const BM1370_STEPS = { freqStep: 25, voltStep: 20 };

export const MINER_MODELS: Record<MinerModelId, MinerModelSpec> = {
  gamma: {
    id: 'gamma',
    label: 'Bitaxe Gamma 601',
    chip: 'BM1370',
    chips: 1,
    stock: { freqMHz: 525, coreVoltageMV: 1150 },
    tiers: {
      // Tension d'usine conservee : a 1100 mV, trois Gamma sur quatre ont
      // remonte de 6 a 22 % d'erreurs de puce (mesure du 30 novembre 2026).
      eco: { freqMHz: 490, coreVoltageMV: 1150 },
      balanced: { freqMHz: 525, coreVoltageMV: 1150 },
      turbo: { freqMHz: 575, coreVoltageMV: 1200 },
      extreme: { freqMHz: 625, coreVoltageMV: 1250 },
    },
    search: { freqMin: 400, freqMax: 650, voltMin: 1000, voltMax: 1250, ...BM1370_STEPS },
    powerLimitW: 25,
    powerCeilingW: 30,
    powerNote: 'Alimentation 5 V 6 A (30 W) : on garde 5 W de marge.',
    powerNoteEn: '5 V 6 A supply (30 W): 5 W of headroom kept.',
    asicMaxC: 65,
    vrMaxC: 80,
    note: 'Avec le dissipateur d’origine, Plebbase voit la puce dépasser 70 °C dès 525 MHz : le refroidissement décide de tout.',
    noteEn: 'With the stock heatsink, Plebbase saw the chip pass 70 °C at 525 MHz already: cooling decides everything.',
    sources: [SRC.plebbaseGamma, SRC.dcentralGuide, SRC.solomining, SRC.benchmark],
  },
  gt: {
    id: 'gt',
    label: 'Bitaxe GT 801',
    chip: 'BM1370',
    chips: 2,
    stock: { freqMHz: 525, coreVoltageMV: 1150 },
    tiers: {
      eco: { freqMHz: 490, coreVoltageMV: 1100 },
      balanced: { freqMHz: 525, coreVoltageMV: 1150 },
      turbo: { freqMHz: 600, coreVoltageMV: 1200 },
      extreme: { freqMHz: 650, coreVoltageMV: 1225 },
    },
    search: { freqMin: 400, freqMax: 650, voltMin: 1000, voltMax: 1250, ...BM1370_STEPS },
    powerLimitW: 80,
    powerCeilingW: 96,
    powerNote: 'Alimentation 12 V 8 A (96 W) recommandée pour l’overclock.',
    powerNoteEn: '12 V 8 A (96 W) supply recommended for overclocking.',
    asicMaxC: 65,
    vrMaxC: 80,
    sources: [SRC.dcentralGuide, SRC.dcentralGt, SRC.benchmark],
  },
  'nerdqaxe-pp': {
    id: 'nerdqaxe-pp',
    label: 'NerdQAxe++',
    chip: 'BM1370',
    chips: 4,
    stock: { freqMHz: 600, coreVoltageMV: 1150 },
    tiers: {
      eco: { freqMHz: 525, coreVoltageMV: 1100 },
      balanced: { freqMHz: 600, coreVoltageMV: 1150 },
      turbo: { freqMHz: 675, coreVoltageMV: 1175 },
      extreme: { freqMHz: 700, coreVoltageMV: 1200 },
    },
    search: { freqMin: 400, freqMax: 700, voltMin: 1000, voltMax: 1200, ...BM1370_STEPS },
    powerLimitW: 90,
    powerCeilingW: 115,
    powerNote: 'Fusible d’origine 8 A : il lâche vers 100 W. Au-delà, alimentation renforcée (350 W) et fusible adapté.',
    powerNoteEn: 'Stock 8 A fuse blows around 100 W. Beyond that, a stronger supply (350 W) and a matching fuse.',
    asicMaxC: 65,
    vrMaxC: 80,
    sources: [SRC.solosatoshiQaxe, SRC.powerminingQaxe, SRC.benchmark],
  },
  nerdqx: {
    id: 'nerdqx',
    label: 'NerdQX',
    chip: 'BM1370',
    chips: 4,
    stock: { freqMHz: 600, coreVoltageMV: 1150 },
    tiers: {
      eco: { freqMHz: 525, coreVoltageMV: 1100 },
      balanced: { freqMHz: 600, coreVoltageMV: 1150 },
      turbo: { freqMHz: 700, coreVoltageMV: 1200 },
      extreme: { freqMHz: 750, coreVoltageMV: 1225 },
    },
    search: { freqMin: 400, freqMax: 800, voltMin: 1000, voltMax: 1250, ...BM1370_STEPS },
    powerLimitW: 120,
    powerCeilingW: 170,
    powerNote: 'Carte refaite pour 4 puces (XT60, jusqu’à 3 ventilateurs) ; annoncée 8 TH/s pour 138 à 170 W. Règle la limite sur ton alimentation.',
    powerNoteEn: 'Redesigned 4-chip board (XT60, up to 3 fans); rated 8 TH/s at 138–170 W. Set the limit to your supply.',
    asicMaxC: 65,
    vrMaxC: 80,
    sources: [SRC.nerdminers, SRC.asicMinerValueQx, SRC.benchmark],
  },
  nerdoctaxe: {
    id: 'nerdoctaxe',
    label: 'NerdOctaxe Gamma',
    chip: 'BM1370',
    chips: 8,
    stock: { freqMHz: 600, coreVoltageMV: 1150 },
    tiers: {
      eco: { freqMHz: 495, coreVoltageMV: 1100 },
      balanced: { freqMHz: 600, coreVoltageMV: 1150 },
      turbo: { freqMHz: 625, coreVoltageMV: 1175 },
      // L'alimentation livree (12 V 18 A, 216 W) ne laisse pas de place au-dela.
      extreme: { freqMHz: 625, coreVoltageMV: 1175 },
    },
    search: { freqMin: 400, freqMax: 650, voltMin: 1000, voltMax: 1200, ...BM1370_STEPS },
    powerLimitW: 190,
    powerCeilingW: 216,
    powerNote: 'Alimentation 12 V 18 A (216 W) livrée : environ 180 W en usine, la marge est mince.',
    powerNoteEn: 'Bundled 12 V 18 A (216 W) supply: about 180 W at stock, little headroom.',
    asicMaxC: 65,
    vrMaxC: 80,
    sources: [SRC.dcentralOctaxe, SRC.benchmark],
  },
  'thor-x1': {
    id: 'thor-x1',
    label: 'Hammer THOR X1',
    chip: 'BM1373',
    chips: 1,
    stock: { freqMHz: 400, coreVoltageMV: 960 },
    // Les trois consignes publiees par le firmware ; rien au-dela de 455 MHz.
    tiers: {
      eco: { freqMHz: 300, coreVoltageMV: 920 },
      balanced: { freqMHz: 400, coreVoltageMV: 960 },
      turbo: { freqMHz: 455, coreVoltageMV: 1000 },
      extreme: { freqMHz: 455, coreVoltageMV: 1000 },
    },
    search: { freqMin: 300, freqMax: 455, freqStep: 25, voltMin: 920, voltMax: 1000, voltStep: 20 },
    powerLimitW: 35,
    powerCeilingW: 50,
    powerNote: 'ThorOS annonce 50 W au plus pour ce modèle.',
    powerNoteEn: 'ThorOS states 50 W at most for this model.',
    // Seuil d'avertissement du firmware (temp_warn_c).
    asicMaxC: 70,
    rebootsOnChange: true,
    note: 'ThorOS redémarre le mineur à chaque réglage : le test est borné aux trois paliers du firmware.',
    noteEn: 'ThorOS reboots the miner on every change: the test stays within the firmware’s three presets.',
    sources: [SRC.dcentralHammer],
  },
};

export const MODEL_ORDER: MinerModelId[] = ['gamma', 'gt', 'nerdqaxe-pp', 'nerdqx', 'nerdoctaxe', 'thor-x1'];

/* ---------- banc d'essai : plan partage par le serveur et la page ---------- */

export type AutotuneGoal = 'efficiency' | 'balanced' | 'hashrate';

export const AUTOTUNE_GOALS: AutotuneGoal[] = ['efficiency', 'balanced', 'hashrate'];

/** Durees du banc d'essai (minutes) : mesure de depart, stabilisation, mesure. */
export const AUTOTUNE_TIMING = { baselineMin: 4, settleMin: 1.5, settleRebootMin: 3, measureMin: 6 };

/** Point de depart et frequence la plus haute essayee, selon l'objectif. */
export function autotuneSearchPlan(spec: MinerModelSpec, goal: AutotuneGoal): { start: TunePoint; maxFreq: number } {
  const { freqMin, freqMax, voltMin, voltStep } = spec.search;
  const stock = spec.stock;
  // Jamais plus de 100 mV sous l'usine : a 1000 mV, un NerdQAxe++ a vu ses
  // puces decrocher (54 % du hashrate attendu) et mettre trois points a revenir.
  const lowVolt = Math.max(voltMin, stock.coreVoltageMV - 100);
  switch (goal) {
    // Efficacite : on ne depasse pas l'usine, on cherche la tension la plus basse.
    case 'efficiency':
      return { start: { freqMHz: Math.max(freqMin, stock.freqMHz - 100), coreVoltageMV: lowVolt }, maxFreq: stock.freqMHz };
    case 'balanced':
      return { start: { freqMHz: Math.max(freqMin, stock.freqMHz - 75), coreVoltageMV: lowVolt }, maxFreq: Math.min(freqMax, stock.freqMHz + 50) };
    // Hashrate : on part de l'usine, un peu sous sa tension, et on monte.
    case 'hashrate':
      return { start: { freqMHz: stock.freqMHz, coreVoltageMV: Math.max(voltMin, stock.coreVoltageMV - 2 * voltStep) }, maxFreq: freqMax };
  }
}

/** Nombre de points probable : chaque pas de frequence, plus la moitie des pas de tension. */
export function autotuneEstimateSteps(spec: MinerModelSpec, goal: AutotuneGoal): number {
  const { start, maxFreq } = autotuneSearchPlan(spec, goal);
  const freqSteps = Math.ceil((maxFreq - start.freqMHz) / spec.search.freqStep) + 1;
  const voltSteps = Math.ceil((spec.search.voltMax - start.coreVoltageMV) / spec.search.voltStep);
  return freqSteps + Math.ceil(voltSteps / 2);
}

/** Duree probable d'un test, en minutes. */
export function autotuneEstimateMinutes(spec: MinerModelSpec, goal: AutotuneGoal): number {
  const perPoint = (spec.rebootsOnChange ? AUTOTUNE_TIMING.settleRebootMin : AUTOTUNE_TIMING.settleMin) + AUTOTUNE_TIMING.measureMin;
  return Math.round(AUTOTUNE_TIMING.baselineMin + autotuneEstimateSteps(spec, goal) * perPoint);
}

/**
 * Un Hammer qui n'est pas le THOR X1 (THOR P2 et suivants) : meme firmware,
 * mais ni les memes puces en serie, ni les memes tensions. Un THOR P2 tourne a
 * 728 MHz / 2252 mV ; le palier Eco du X1 (300 MHz / 920 mV) l'a fait tomber.
 * Tant qu'il n'a pas sa fiche, l'appli ne regle ni sa frequence ni sa tension.
 */
export function isUnknownHammer(model?: string): boolean {
  const compact = (model || '').toUpperCase().replace(/[\s_-]+/g, '');
  return /THOR|HAMMER/.test(compact) && !/X1/.test(compact);
}

/** Pourquoi l'appli refuse de regler ce modele, ou null s'il est reglable. */
export function tuningUnsupportedReason(model?: string): { fr: string; en: string } | null {
  if (!isUnknownHammer(model)) return null;
  const name = (model || 'Hammer').trim();
  return {
    fr: `Réglage refusé : le ${name} n’a pas de fiche dans FindMyMiners (seul le THOR X1 en a une). Règle sa fréquence et sa tension depuis sa propre interface.`,
    en: `Tuning refused: the ${name} has no profile in FindMyMiners (only the THOR X1 has one). Set its frequency and voltage from its own interface.`,
  };
}

/**
 * Reconnait le modele d'apres le nom de carte remonte par le firmware, la puce
 * et, a defaut, le nombre de puces. Null : modele inconnu (paliers par puce).
 */
export function detectMinerModel(opts: { model?: string; chipType?: string; chipCount?: number }): MinerModelSpec | null {
  const raw = (opts.model || '').toUpperCase();
  const compact = raw.replace(/[\s_-]+/g, '');
  const chip = (opts.chipType || '').toUpperCase();
  const bm1370 = !chip || chip.includes('BM1370');

  // Avant tout le reste : un THOR P2 ne doit jamais heriter de la fiche du X1,
  // ni par son nom, ni par sa puce, ni par son nombre de puces.
  if (isUnknownHammer(opts.model)) return null;
  if (/THOR/.test(compact) && (!chip || chip.includes('BM1373'))) return MINER_MODELS['thor-x1'];
  if (chip.includes('BM1373')) return MINER_MODELS['thor-x1'];
  // Une autre puce (Supra BM1368, Ultra BM1366…) : pas de fiche.
  if (!bm1370) return null;
  if (/OCTAXE/.test(compact)) return MINER_MODELS.nerdoctaxe;
  if (/NERDQX/.test(compact)) return MINER_MODELS.nerdqx;
  // « NerdQAxe+ » (un seul +) porte des BM1368 : seul le ++ est un BM1370.
  if (/NERDQAXE\+\+/.test(compact)) return MINER_MODELS['nerdqaxe-pp'];
  if (/GAMMAGT|BITAXEGT|GT80\d/.test(compact) || /\bGT\b|\b80[01]\b/.test(raw)) return MINER_MODELS.gt;
  // Sans puce declaree, « Bitaxe Supra / Ultra / Hex / Max » n'est pas une Gamma.
  if (/GAMMA|BITAXE|\b60[0-9]\b/.test(raw) && !/SUPRA|ULTRA|HEX|\bMAX\b/.test(raw)) return MINER_MODELS.gamma;

  switch (opts.chipCount) {
    case 1: return MINER_MODELS.gamma;
    case 2: return MINER_MODELS.gt;
    case 4: return MINER_MODELS['nerdqaxe-pp'];
    case 8: return MINER_MODELS.nerdoctaxe;
    default: return null;
  }
}
