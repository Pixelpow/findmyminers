/**
 * Banc d'essai automatique : trouve, mineur par mineur, le reglage
 * frequence / tension que SA machine tient le mieux.
 *
 * Le rendement d'un BM1370 depend surtout de son refroidissement (Plebbase
 * mesure de 9 a 18 J/TH sur un meme Gamma selon le dissipateur) : un tableau
 * ne peut pas dire ce que tient une machine precise. On la mesure donc, avec
 * la methode de l'outil de la communaute (bitaxe-hashrate-benchmark) :
 *   - on part du bas de la plage du modele (lib/miner-models) ;
 *   - un point stable fait monter la frequence d'un pas (25 MHz), un point
 *     instable fait monter la tension d'un pas (20 mV) ;
 *   - chaque point : stabilisation (90 s, 3 min si le firmware redemarre),
 *     puis 6 min de mesure lues dans le poll de la flotte, sans requete en
 *     plus vers le mineur.
 *
 * Stable = hashrate mesure >= 94 % du hashrate attendu a cette frequence, taux
 * d'erreurs pas plus haut qu'au depart (+3 points), pas de redemarrage.
 *
 * Securites :
 *   - bornes de la fiche du modele, puis celles de la puce (hardware-limits)
 *     au moment d'envoyer ;
 *   - temperature ou puissance au-dessus de la limite : le test s'arrete ;
 *   - mineur hors ligne trop longtemps, annulation, redemarrage du serveur :
 *     le mineur retrouve son reglage de depart ;
 *   - a la fin, le mineur revient TOUJOURS a son reglage de depart : le
 *     meilleur point est propose, l'utilisateur l'applique s'il le veut.
 *
 * Pendant un test, le mineur sort du planning d'overclock, de la veille
 * programmee, du redemarrage automatique et des alertes de hashrate
 * (`isAutotuning`).
 *
 * L'etat est ecrit dans data/autotune.json, et partage entre les copies du
 * module (boucle serveur et routes d'API) via globalThis.
 */
import fs from 'node:fs';
import path from 'node:path';
import { updateDashboardConfig, type DashboardConfig, type MinerNode } from '@/server/miner-config';
import type { PollResult } from '@/server/drivers/types';
import { applyOverclock } from '@/server/overclock-apply';
import { appendMinerEvent } from '@/server/event-history';
import { executeMinerAction, isMinerActionSupported } from '@/server/miner-actions';
import { isFirmwareUpdating } from '@/server/firmware-lock';
import { CHIP_MAX_VOLTAGE } from '@/lib/overclock';
import {
  AUTOTUNE_TIMING,
  autotuneEstimateSteps as estimateSteps,
  autotuneSearchPlan as searchPlan,
  detectMinerModel,
  MINER_MODELS,
  type AutotuneGoal,
  type MinerModelId,
  type MinerModelSpec,
  type TunePoint,
} from '@/lib/miner-models';

export { AUTOTUNE_GOALS, type AutotuneGoal } from '@/lib/miner-models';
export type AutotunePointStatus = 'stable' | 'unstable' | 'hot' | 'power';
export type AutotuneState = 'baseline' | 'settling' | 'measuring' | 'restoring' | 'done' | 'cancelled' | 'failed';

export type AutotunePoint = TunePoint & {
  hashrateTHs: number;
  powerW: number;
  /** J/TH ; 0 quand la puissance n'est pas mesuree. */
  jth: number;
  asicC: number;
  vrC?: number;
  errorPct?: number;
  /** Hashrate mesure / hashrate attendu a cette frequence. */
  ratio?: number;
  status: AutotunePointStatus;
  ts: number;
};

export type AutotuneSample = {
  ts: number;
  hashrateTHs: number;
  powerW: number;
  asicC: number;
  vrC?: number;
  expectedTHs?: number;
  errorPct?: number;
  uptime?: number;
  frequencyMHz?: number;
};

export type AutotuneJob = {
  orgId: string;
  minerId: string;
  minerName: string;
  modelId: MinerModelId;
  goal: AutotuneGoal;
  powerLimitW: number;
  state: AutotuneState;
  /** Etat final, une fois le reglage de depart remis. */
  endState?: 'done' | 'cancelled' | 'failed';
  reason?: string;
  reasonEn?: string;
  startedAt: number;
  endedAt?: number;
  phaseSince: number;
  /** Reglage du mineur au lancement : il le retrouve a la fin, quoi qu'il arrive. */
  original?: TunePoint;
  /** Point en cours d'essai. */
  target?: TunePoint;
  samples: AutotuneSample[];
  baseline?: AutotunePoint;
  points: AutotunePoint[];
  /** `isOriginal` : le reglage de depart reste le meilleur. */
  best?: AutotunePoint & { applyVoltageMV: number; isOriginal?: boolean };
  offlineSince?: number;
  /**
   * Horodatage de la derniere mesure prise en compte. La boucle serveur et le
   * navigateur peuvent livrer leurs polls dans le desordre : une mesure plus
   * ancienne faisait croire a un redemarrage (uptime qui recule).
   */
  lastSampleTs?: number;
  /** Des puces ont decroche (hashrate effondre) : redemarrer avant de mesurer encore. */
  needsReboot?: boolean;
  /** Le point en cours a redemarre le mineur : stabilisation plus longue. */
  rebooting?: boolean;
  restoreFailed?: boolean;
  loggedEnd?: boolean;
};

/** Ce que l'interface recoit : sans les mesures brutes. */
export type AutotuneJobView = Omit<AutotuneJob, 'orgId' | 'samples' | 'loggedEnd'> & {
  live?: AutotuneSample;
  phaseEndsAt?: number;
  estimateSteps: number;
};

/* ---------- constantes ---------- */

const BASELINE_MS = AUTOTUNE_TIMING.baselineMin * 60_000;
const SETTLE_MS = AUTOTUNE_TIMING.settleMin * 60_000;
const SETTLE_REBOOT_MS = AUTOTUNE_TIMING.settleRebootMin * 60_000;
const MEASURE_MS = AUTOTUNE_TIMING.measureMin * 60_000;
const MIN_SAMPLES = 8;
/** Objectif du test, pour le journal en français. */
const GOAL_FR: Record<AutotuneGoal, string> = { efficiency: 'efficacité', balanced: 'équilibre', hashrate: 'hashrate' };
const OFFLINE_LIMIT_MS = 3 * 60_000;
const OFFLINE_LIMIT_REBOOT_MS = 5 * 60_000;
const STABLE_RATIO = 0.94;
/**
 * En dessous, des puces ont decroche (vu sur un NerdQAxe++ a 1000 mV : 54 %
 * du hashrate attendu). Elles ne reviennent que lentement, meme tension
 * remontee, et fausseraient les points suivants : le mineur redemarre.
 */
const SEVERE_RATIO = 0.85;
const ERROR_FLOOR_PCT = 5;
const ERROR_MARGIN_PCT = 3;
/** Marge ajoutee a la tension du point retenu, pour la duree. */
const VOLT_MARGIN_MV = 10;
/** Equilibre : le meilleur J/TH parmi les points a 95 % du meilleur hashrate. */
const BALANCED_KEEP_RATIO = 0.95;
const RESTORE_GIVE_UP_MS = 30 * 60_000;
const SAMPLE_MIN_GAP_MS = 10_000;
const KEEP_FINISHED_MS = 30 * 24 * 60 * 60_000;

const ACTIVE: ReadonlySet<AutotuneState> = new Set(['baseline', 'settling', 'measuring', 'restoring']);

/* ---------- etat partage et persistance ---------- */

const FILE = path.join(process.cwd(), 'data', 'autotune.json');

type Store = { jobs: Record<string, AutotuneJob>; busy: Set<string> };
type SharedGlobal = typeof globalThis & { __fmmAutotune?: Store };

const keyOf = (orgId: string, minerId: string) => `${orgId}:${minerId}`;

function store(): Store {
  const shared = globalThis as SharedGlobal;
  if (shared.__fmmAutotune) return shared.__fmmAutotune;
  let jobs: Record<string, AutotuneJob> = {};
  try {
    const parsed = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    if (parsed && typeof parsed.jobs === 'object' && parsed.jobs) jobs = parsed.jobs;
  } catch {
    // Pas encore de fichier : aucun test.
  }
  // Un test coupe par un redemarrage du serveur : le mineur peut etre reste
  // sur un point d'essai. Retour a son reglage de depart au prochain poll.
  const now = Date.now();
  for (const job of Object.values(jobs)) {
    if (!ACTIVE.has(job.state) || job.state === 'restoring') continue;
    stopWith(job, 'failed', now,
      'Serveur redémarré pendant le test : retour au réglage de départ.',
      'Server restarted during the test: back to the original settings.');
  }
  shared.__fmmAutotune = { jobs, busy: new Set() };
  return shared.__fmmAutotune;
}

function save(): void {
  const { jobs } = store();
  try {
    fs.mkdirSync(path.dirname(FILE), { recursive: true });
    const tmp = `${FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ jobs }));
    fs.renameSync(tmp, FILE);
  } catch (error) {
    console.warn(`[autotune] ecriture impossible : ${(error as Error).message}`);
  }
}

/* ---------- recherche (plan dans lib/miner-models) ---------- */

/** Point suivant apres un essai ; null : la recherche est finie. */
function nextPoint(spec: MinerModelSpec, goal: AutotuneGoal, point: AutotunePoint): TunePoint | null {
  const { maxFreq } = searchPlan(spec, goal);
  const { freqStep, voltStep, voltMax } = spec.search;
  if (point.status === 'stable') {
    if (point.freqMHz >= maxFreq) return null;
    return { freqMHz: Math.min(maxFreq, point.freqMHz + freqStep), coreVoltageMV: point.coreVoltageMV };
  }
  if (point.status === 'unstable') {
    if (point.coreVoltageMV >= voltMax) return null;
    return { freqMHz: point.freqMHz, coreVoltageMV: Math.min(voltMax, point.coreVoltageMV + voltStep) };
  }
  // Trop chaud ou trop gourmand : monter ne ferait qu'empirer.
  return null;
}

/** Le meilleur point stable pour l'objectif (le depart compris). */
function pickBest(goal: AutotuneGoal, candidates: AutotunePoint[]): AutotunePoint | null {
  const stable = candidates.filter((p) => p.status === 'stable' && p.hashrateTHs > 0);
  if (!stable.length) return null;
  const byJth = (a: AutotunePoint, b: AutotunePoint) => (a.jth || Infinity) - (b.jth || Infinity);
  if (goal === 'efficiency') return [...stable].sort(byJth)[0];
  if (goal === 'hashrate') return [...stable].sort((a, b) => b.hashrateTHs - a.hashrateTHs || byJth(a, b))[0];
  const top = Math.max(...stable.map((p) => p.hashrateTHs));
  return stable.filter((p) => p.hashrateTHs >= top * BALANCED_KEEP_RATIO).sort(byJth)[0];
}

/* ---------- mesures ---------- */

const mean = (values: number[]) => (values.length ? values.reduce((s, v) => s + v, 0) / values.length : 0);

/** Moyenne sans les extremes (10 % de chaque cote). */
function trimmedMean(values: number[]): number {
  if (values.length < 5) return mean(values);
  const sorted = [...values].sort((a, b) => a - b);
  const cut = Math.max(1, Math.floor(sorted.length * 0.1));
  return mean(sorted.slice(cut, sorted.length - cut));
}

function toSample(live: PollResult): AutotuneSample {
  const s = live.snapshot;
  // Le hashrate mesure par les puces (AxeOS 2.12+) suit un changement de
  // frequence tout de suite ; celui deduit des parts, avec du retard.
  const chipSum = (live.chips?.chips ?? []).reduce((sum, chip) => sum + (chip.hashrateGHs ?? 0), 0);
  return {
    ts: s.ts,
    hashrateTHs: chipSum > 0 ? chipSum / 1000 : s.hashrateTHs,
    powerW: s.powerW,
    // AxeOS : temperature de la puce (le regulateur a la sienne) ; ailleurs, la plus haute.
    asicC: live.source === 'axeos' ? s.tempAvg : s.tempMax || s.tempAvg,
    vrC: s.vrTemp,
    expectedTHs: s.expectedTHs,
    errorPct: live.chips?.errorRatePct,
    uptime: live.uptime,
    frequencyMHz: live.frequencyMHz,
  };
}

function breachOf(sample: AutotuneSample, spec: MinerModelSpec, powerLimitW: number): 'hot' | 'power' | null {
  if (sample.asicC >= spec.asicMaxC) return 'hot';
  if (spec.vrMaxC && sample.vrC && sample.vrC >= spec.vrMaxC) return 'hot';
  if (sample.powerW > powerLimitW) return 'power';
  return null;
}

function summarise(job: AutotuneJob, point: TunePoint, samples: AutotuneSample[], forced?: AutotunePointStatus): AutotunePoint {
  const hashrateTHs = trimmedMean(samples.map((s) => s.hashrateTHs).filter((v) => v > 0));
  const powerW = mean(samples.map((s) => s.powerW).filter((v) => v > 0));
  const errors = samples.map((s) => s.errorPct).filter((v): v is number => typeof v === 'number');
  const vrs = samples.map((s) => s.vrC ?? 0).filter((v) => v > 0);
  const firmwareExpected = mean(samples.map((s) => s.expectedTHs ?? 0).filter((v) => v > 0));
  // Sans attendu du firmware (ThorOS) : le debit par MHz mesure au depart.
  const base = job.baseline;
  const perMHz = base && base.freqMHz > 0 && base.hashrateTHs > 0 ? base.hashrateTHs / base.freqMHz : 0;
  const expected = firmwareExpected > 0 ? firmwareExpected : perMHz * point.freqMHz;
  const ratio = expected > 0 && hashrateTHs > 0 ? hashrateTHs / expected : undefined;
  const errorPct = errors.length ? mean(errors) : undefined;
  const errorLimit = Math.max(ERROR_FLOOR_PCT, (base?.errorPct ?? 0) + ERROR_MARGIN_PCT);
  const stable = hashrateTHs > 0
    && (ratio === undefined || ratio >= STABLE_RATIO)
    && (errorPct === undefined || errorPct <= errorLimit);
  return {
    freqMHz: point.freqMHz,
    coreVoltageMV: point.coreVoltageMV,
    hashrateTHs: Math.round(hashrateTHs * 1000) / 1000,
    powerW: Math.round(powerW * 10) / 10,
    jth: hashrateTHs > 0 && powerW > 0 ? Math.round((powerW / hashrateTHs) * 100) / 100 : 0,
    asicC: Math.round(Math.max(0, ...samples.map((s) => s.asicC)) * 10) / 10,
    ...(vrs.length ? { vrC: Math.max(...vrs) } : {}),
    ...(errorPct !== undefined ? { errorPct: Math.round(errorPct * 100) / 100 } : {}),
    ...(ratio !== undefined ? { ratio: Math.round(ratio * 1000) / 1000 } : {}),
    status: forced ?? (stable ? 'stable' : 'unstable'),
    ts: Date.now(),
  };
}

/* ---------- transitions ---------- */

function stopWith(job: AutotuneJob, endState: 'done' | 'cancelled' | 'failed', now: number, reason?: string, reasonEn?: string): void {
  job.endState = endState;
  if (reason) job.reason = reason;
  if (reasonEn) job.reasonEn = reasonEn;
  job.target = undefined;
  job.samples = [];
  job.phaseSince = now;
  // Rien n'a encore ete change : pas de reglage a remettre.
  if (!job.original || job.state === 'baseline') {
    job.state = endState;
    job.endedAt = now;
    return;
  }
  job.state = 'restoring';
}

async function tryPoint(job: AutotuneJob, miner: MinerNode, point: TunePoint, now: number): Promise<void> {
  job.target = point;
  job.samples = [];
  job.phaseSince = now;
  job.state = 'settling';
  const outcome = await applyOverclock({ miner, orgId: job.orgId, custom: point, quiet: true });
  if (!outcome.ok) {
    stopWith(job, 'failed', Date.now(),
      `Réglage refusé à ${point.freqMHz} MHz / ${point.coreVoltageMV} mV : ${outcome.error || 'erreur inconnue'}.`,
      `Setting refused at ${point.freqMHz} MHz / ${point.coreVoltageMV} mV: ${outcome.error || 'unknown error'}.`);
    return;
  }
  // Apres un point effondre : redemarrage avec le nouveau reglage, et une
  // stabilisation plus longue.
  job.rebooting = await rebootIfNeeded(job, miner);
}

/** Fin de la recherche : le meilleur point est retenu, le depart sera remis. */
function finishSearch(job: AutotuneJob, spec: MinerModelSpec, now: number): void {
  const best = pickBest(job.goal, [...(job.baseline ? [job.baseline] : []), ...job.points]);
  if (best && best === job.baseline) {
    // Le reglage de depart, eprouve depuis longtemps : sans marge en plus.
    job.best = { ...best, applyVoltageMV: best.coreVoltageMV, isOriginal: true };
    stopWith(job, 'done', now);
  } else if (best) {
    const ceiling = Math.min(spec.search.voltMax, CHIP_MAX_VOLTAGE[spec.chip]);
    job.best = { ...best, applyVoltageMV: Math.min(ceiling, best.coreVoltageMV + VOLT_MARGIN_MV) };
    stopWith(job, 'done', now);
  } else {
    stopWith(job, 'done', now,
      'Aucun point stable trouvé : garde ton réglage actuel.',
      'No stable point found: keep your current settings.');
  }
}

async function afterPoint(job: AutotuneJob, miner: MinerNode, spec: MinerModelSpec, point: AutotunePoint, now: number): Promise<void> {
  job.points.push(point);
  if (point.status === 'hot') {
    job.reason = `Arrêt à ${point.freqMHz} MHz : ${point.asicC} °C, limite ${spec.asicMaxC} °C. Le refroidissement plafonne la machine ici.`;
    job.reasonEn = `Stopped at ${point.freqMHz} MHz: ${point.asicC} °C, limit ${spec.asicMaxC} °C. Cooling caps the machine here.`;
  } else if (point.status === 'power') {
    job.reason = `Arrêt à ${point.freqMHz} MHz : ${point.powerW} W, limite ${job.powerLimitW} W.`;
    job.reasonEn = `Stopped at ${point.freqMHz} MHz: ${point.powerW} W, limit ${job.powerLimitW} W.`;
  }
  // Hashrate effondre : des puces ont decroche. Le firmware ThorOS redemarre
  // deja a chaque reglage ; ailleurs, on redemarre le mineur avant la suite.
  if (point.status === 'unstable' && point.ratio !== undefined && point.ratio < SEVERE_RATIO && !spec.rebootsOnChange) {
    job.needsReboot = true;
  }
  const next = nextPoint(spec, job.goal, point);
  if (!next) {
    finishSearch(job, spec, now);
    return;
  }
  await tryPoint(job, miner, next, now);
}

/** Redemarre le mineur si des puces ont decroche ; le reglage envoye est garde (NVS). */
async function rebootIfNeeded(job: AutotuneJob, miner: MinerNode): Promise<boolean> {
  if (!job.needsReboot) return false;
  try {
    await executeMinerAction({ miner, orgId: job.orgId, action: 'reboot', quiet: true });
    job.needsReboot = false;
    return true;
  } catch {
    return false;
  }
}

async function restore(job: AutotuneJob, miner: MinerNode, now: number): Promise<void> {
  if (job.original) {
    const outcome = await applyOverclock({ miner, orgId: job.orgId, custom: job.original, quiet: true });
    // Rendu avec des puces decrochees, il garderait un hashrate amoindri.
    if (outcome.ok) await rebootIfNeeded(job, miner);
    if (!outcome.ok) {
      if (now - job.phaseSince < RESTORE_GIVE_UP_MS) return; // nouvel essai au prochain poll
      job.state = 'failed';
      job.endedAt = now;
      job.restoreFailed = true;
      job.reason = `${job.reason ? `${job.reason} ` : ''}Le réglage de départ (${job.original.freqMHz} MHz / ${job.original.coreVoltageMV} mV) n’a pas pu être remis : vérifie ce mineur.`;
      job.reasonEn = `${job.reasonEn ? `${job.reasonEn} ` : ''}The original settings (${job.original.freqMHz} MHz / ${job.original.coreVoltageMV} mV) could not be restored: check this miner.`;
      return;
    }
  }
  job.state = job.endState ?? 'failed';
  job.endedAt = now;
}

/** Une ligne au journal du mineur, une seule fois par test. */
async function logEnd(job: AutotuneJob): Promise<void> {
  if (job.loggedEnd || ACTIVE.has(job.state)) return;
  job.loggedEnd = true;
  const original = job.original ? `${job.original.freqMHz} MHz / ${job.original.coreVoltageMV} mV` : '';
  const message = job.state === 'done' && job.best
    ? job.best.isOriginal
      ? `Auto-tune finished: the current settings ${original} remain the best.`
      : `Auto-tune finished: best ${job.best.freqMHz} MHz / ${job.best.applyVoltageMV} mV (${job.best.hashrateTHs.toFixed(2)} TH/s, ${job.best.jth.toFixed(1)} J/TH). Original settings ${original} restored; apply it from Overclock.`
    : job.state === 'cancelled'
      ? `Auto-tune cancelled${original ? `: original settings ${original} restored` : ''}.`
      : `Auto-tune stopped: ${job.reasonEn || 'unknown reason'}`;
  // Le journal de la fiche l'affiche en français quand l'interface l'est.
  const messageFr = job.state === 'done' && job.best
    ? job.best.isOriginal
      ? `Réglage auto terminé : le réglage actuel ${original} reste le meilleur.`
      : `Réglage auto terminé : meilleur point ${job.best.freqMHz} MHz / ${job.best.applyVoltageMV} mV (${job.best.hashrateTHs.toFixed(2)} TH/s, ${job.best.jth.toFixed(1)} J/TH). Réglage d’origine ${original} remis ; applique-le depuis Overclock.`
    : job.state === 'cancelled'
      ? `Réglage auto annulé${original ? ` : réglage d’origine ${original} remis` : ''}.`
      : `Réglage auto arrêté : ${job.reason || 'raison inconnue'}`;
  await appendMinerEvent({
    ts: Date.now(),
    type: 'autotune',
    category: 'action',
    severity: job.restoreFailed ? 'critical' : job.state === 'failed' ? 'warning' : 'info',
    minerId: job.minerId,
    minerName: job.minerName,
    message,
    metadata: { messageFr },
  }, job.orgId).catch(() => {});
}

async function advance(job: AutotuneJob, miner: MinerNode, live: PollResult | null, now: number): Promise<void> {
  const spec = MINER_MODELS[job.modelId];
  if (job.state === 'restoring') {
    await restore(job, miner, now);
    return;
  }

  if (!live) {
    job.offlineSince ??= now;
    const limit = spec.rebootsOnChange || job.rebooting ? OFFLINE_LIMIT_REBOOT_MS : OFFLINE_LIMIT_MS;
    if (now - job.offlineSince > limit) {
      stopWith(job, 'failed', now,
        'Le mineur ne répond plus : test arrêté, retour au réglage de départ dès son retour.',
        'The miner stopped responding: test stopped, back to the original settings as soon as it returns.');
    }
    return;
  }
  job.offlineSince = undefined;
  const sample = toSample(live);
  // Une mesure plus ancienne que la derniere vue (polls livres dans le
  // desordre) est ignoree : elle ferait croire a un redemarrage.
  if (job.lastSampleTs && sample.ts <= job.lastSampleTs) return;
  job.lastSampleTs = sample.ts;

  if (job.state === 'baseline') {
    if (!job.original) {
      if (!(live.frequencyMHz && live.frequencyMHz > 0 && live.coreVoltageMV && live.coreVoltageMV > 0)) {
        stopWith(job, 'failed', now, 'Réglage actuel illisible : test annulé.', 'Current settings unreadable: test cancelled.');
        return;
      }
      job.original = { freqMHz: Math.round(live.frequencyMHz), coreVoltageMV: Math.round(live.coreVoltageMV) };
    }
    const breach = breachOf(sample, spec, job.powerLimitW);
    if (breach) {
      // Rien n'a encore change : le test s'arrete sans rien remettre.
      stopWith(job, 'failed', now,
        breach === 'hot'
          ? `Déjà ${sample.asicC} °C avant le test (limite ${spec.asicMaxC} °C) : améliore le refroidissement d’abord.`
          : `Déjà ${sample.powerW} W avant le test (limite ${job.powerLimitW} W).`,
        breach === 'hot'
          ? `Already ${sample.asicC} °C before the test (limit ${spec.asicMaxC} °C): improve cooling first.`
          : `Already ${sample.powerW} W before the test (limit ${job.powerLimitW} W).`);
      return;
    }
    pushSample(job, sample);
    if (now - job.phaseSince < BASELINE_MS || job.samples.length < MIN_SAMPLES / 2) return;
    job.baseline = summarise(job, job.original, job.samples, 'stable');
    await tryPoint(job, miner, searchPlan(spec, job.goal).start, now);
    return;
  }

  const target = job.target;
  if (!target) {
    finishSearch(job, spec, now);
    return;
  }

  const breach = breachOf(sample, spec, job.powerLimitW);
  if (breach) {
    await afterPoint(job, miner, spec, summarise(job, target, [...job.samples, sample], breach), now);
    return;
  }

  if (job.state === 'settling') {
    const settleMs = spec.rebootsOnChange || job.rebooting ? SETTLE_REBOOT_MS : SETTLE_MS;
    if (now - job.phaseSince < settleMs) return;
    // Le firmware doit avoir pris la nouvelle frequence : sinon il ne
    // l'applique pas a chaud, et tout le test mesurerait l'ancien reglage.
    if (sample.frequencyMHz && Math.abs(sample.frequencyMHz - target.freqMHz) > 2) {
      stopWith(job, 'failed', now,
        `Le mineur annonce ${sample.frequencyMHz} MHz au lieu de ${target.freqMHz} : son firmware n’applique pas le réglage à chaud.`,
        `The miner reports ${sample.frequencyMHz} MHz instead of ${target.freqMHz}: its firmware does not apply settings live.`);
      return;
    }
    job.state = 'measuring';
    job.phaseSince = now;
    job.samples = [];
    job.rebooting = false;
  }

  // Un redemarrage pendant la mesure : le point n'est pas tenu.
  const previous = job.samples[job.samples.length - 1];
  if (previous?.uptime && sample.uptime && sample.uptime < previous.uptime) {
    await afterPoint(job, miner, spec, summarise(job, target, job.samples, 'unstable'), now);
    return;
  }
  pushSample(job, sample);
  if (now - job.phaseSince < MEASURE_MS || job.samples.length < MIN_SAMPLES) return;
  await afterPoint(job, miner, spec, summarise(job, target, job.samples), now);
}

function pushSample(job: AutotuneJob, sample: AutotuneSample): void {
  const last = job.samples[job.samples.length - 1];
  // Le poll du navigateur et celui de la boucle peuvent tomber ensemble.
  if (last && sample.ts - last.ts < SAMPLE_MIN_GAP_MS) return;
  job.samples.push(sample);
}

/* ---------- API du module ---------- */

/** Un test tourne (ou remet le reglage de depart) sur ce mineur. */
export function isAutotuning(orgId: string, minerId: string): boolean {
  const job = store().jobs[keyOf(orgId, minerId)];
  return Boolean(job && ACTIVE.has(job.state));
}

/**
 * Un point d'essai est en cours : baisse de hashrate et coupure (ThorOS
 * redemarre a chaque point) sont attendues. Pendant la remise du reglage de
 * depart, en revanche, les alertes reprennent : un mineur tombe en plein
 * test doit se signaler.
 */
export function isAutotuneTesting(orgId: string, minerId: string): boolean {
  const state = store().jobs[keyOf(orgId, minerId)]?.state;
  return state === 'baseline' || state === 'settling' || state === 'measuring';
}

/**
 * Appele a chaque poll de la flotte (sans await) : fait avancer chaque test
 * de l'organisation d'apres la mesure qui vient d'arriver.
 */
export async function tickAutotune(args: { orgId: string; miners: MinerNode[]; live: Map<string, PollResult | null> }): Promise<void> {
  const s = store();
  const now = Date.now();
  let changed = false;
  for (const [key, job] of Object.entries(s.jobs)) {
    if (job.orgId !== args.orgId) continue;
    if (!ACTIVE.has(job.state)) {
      if (job.endedAt && now - job.endedAt > KEEP_FINISHED_MS) {
        delete s.jobs[key];
        changed = true;
      }
      continue;
    }
    if (s.busy.has(key)) continue;
    const miner = args.miners.find((m) => m.id === job.minerId);
    s.busy.add(key);
    try {
      if (!miner) {
        job.state = 'failed';
        job.endedAt = now;
        job.reason = 'Mineur retiré ou désactivé pendant le test.';
        job.reasonEn = 'Miner removed or disabled during the test.';
      } else {
        await advance(job, miner, args.live.get(job.minerId) ?? null, now);
      }
      await logEnd(job);
      changed = true;
    } catch (error) {
      console.warn(`[autotune] ${job.minerName} : ${(error as Error).message}`);
    } finally {
      s.busy.delete(key);
    }
  }
  if (changed) save();
}

export type StartResult = { minerId: string; ok: boolean; error?: string };

export async function startAutotune(args: {
  orgId: string;
  miner: MinerNode;
  /** Ce que le dernier poll sait du mineur. */
  live: { online: boolean; model?: string; chipType?: string };
  goal: AutotuneGoal;
  powerLimitW?: number;
}): Promise<StartResult> {
  const { orgId, miner, live, goal } = args;
  const fail = (error: string): StartResult => ({ minerId: miner.id, ok: false, error });
  if (isAutotuning(orgId, miner.id)) return fail('Un test tourne déjà sur ce mineur.');
  if (isFirmwareUpdating(orgId, miner.id)) return fail('Mise à jour du firmware en cours sur ce mineur.');
  if (!live.online) return fail('Mineur hors ligne.');
  if (miner.managedBy === 'agent') return fail('Mineur piloté par un agent : test impossible à distance.');
  if (!isMinerActionSupported(miner, 'frequency') || !isMinerActionSupported(miner, 'voltage')) {
    return fail('Ce mineur ne se règle pas en fréquence et tension.');
  }
  const spec = detectMinerModel({ model: live.model || miner.model, chipType: live.chipType });
  if (!spec) return fail('Modèle non reconnu : pas de bornes sûres connues pour le tester.');
  const requested = Number(args.powerLimitW);
  const powerLimitW = Number.isFinite(requested) && requested > 0
    ? Math.min(spec.powerCeilingW, Math.max(5, Math.round(requested)))
    : spec.powerLimitW;

  const now = Date.now();
  const s = store();
  s.jobs[keyOf(orgId, miner.id)] = {
    orgId,
    minerId: miner.id,
    minerName: miner.name,
    modelId: spec.id,
    goal,
    powerLimitW,
    state: 'baseline',
    startedAt: now,
    phaseSince: now,
    samples: [],
    points: [],
  };
  save();
  await appendMinerEvent({
    ts: now,
    type: 'autotune',
    category: 'action',
    severity: 'info',
    minerId: miner.id,
    minerName: miner.name,
    message: `Auto-tune started (${goal}, ${spec.label}, power limit ${powerLimitW} W).`,
    metadata: { messageFr: `Réglage auto lancé (${GOAL_FR[goal]}, ${spec.label}, limite ${powerLimitW} W).` },
  }, orgId).catch(() => {});
  return { minerId: miner.id, ok: true };
}

type ScheduleGlobal = typeof globalThis & { __fmmAutotuneScheduling?: boolean };

/**
 * Reglage auto programme (Overclock › Programmer) : a l'heure choisie, la
 * nuit, sur les mineurs en ligne et en minage, si aucun test ne tourne.
 * Le resultat attend le clic « Appliquer » du matin, comme un test lance a
 * la main. Appele a chaque poll de la flotte, sans await.
 */
export async function maybeStartScheduledAutotune(args: {
  orgId: string;
  config: DashboardConfig;
  fleet: Array<{ id: string; online: boolean; model?: string; chipType?: string; powerMode?: string }>;
}): Promise<void> {
  const { orgId, config, fleet } = args;
  const schedule = config.autotuneSchedule;
  if (!schedule?.enabled || new Date().getHours() !== schedule.hour) return;
  const now = Date.now();
  const last = schedule.lastRunAt ?? 0;
  // Une seule fois par nuit ; ensuite tous les 30 ou 90 jours.
  if (now - last < Math.max(20 * 60 * 60_000, (schedule.everyDays - 0.5) * 24 * 60 * 60_000)) return;
  const shared = globalThis as ScheduleGlobal;
  if (shared.__fmmAutotuneScheduling) return;
  if (Object.values(store().jobs).some((job) => job.orgId === orgId && ACTIVE.has(job.state))) return;
  shared.__fmmAutotuneScheduling = true;
  try {
    // Note d'abord le lancement : un second poll ne relance rien.
    await updateDashboardConfig({ autotuneSchedule: { ...schedule, lastRunAt: now, enabled: schedule.everyDays > 0 } }, orgId);
    for (const miner of config.miners) {
      if (!miner.enabled || (schedule.minerIds?.length && !schedule.minerIds.includes(miner.id))) continue;
      const live = fleet.find((entry) => entry.id === miner.id);
      if (!live?.online || (live.powerMode && live.powerMode !== 'mining')) continue;
      await startAutotune({ orgId, miner, live: { online: true, model: live.model, chipType: live.chipType }, goal: schedule.goal }).catch(() => {});
    }
  } finally {
    shared.__fmmAutotuneScheduling = false;
  }
}

export async function cancelAutotune(orgId: string, minerId: string): Promise<boolean> {
  const job = store().jobs[keyOf(orgId, minerId)];
  if (!job || !ACTIVE.has(job.state) || job.state === 'restoring') return false;
  stopWith(job, 'cancelled', Date.now(), 'Test annulé.', 'Test cancelled.');
  // Annule pendant la mesure de depart : rien a remettre, c'est deja fini.
  await logEnd(job);
  save();
  return true;
}

/** Efface le resultat d'un test termine. */
export function dismissAutotune(orgId: string, minerId: string): boolean {
  const s = store();
  const key = keyOf(orgId, minerId);
  const job = s.jobs[key];
  if (!job || ACTIVE.has(job.state)) return false;
  delete s.jobs[key];
  save();
  return true;
}

function phaseEnd(job: AutotuneJob): number | undefined {
  const spec = MINER_MODELS[job.modelId];
  switch (job.state) {
    case 'baseline': return job.phaseSince + BASELINE_MS;
    case 'settling': return job.phaseSince + (spec.rebootsOnChange || job.rebooting ? SETTLE_REBOOT_MS : SETTLE_MS);
    case 'measuring': return job.phaseSince + MEASURE_MS;
    default: return undefined;
  }
}

function toView(job: AutotuneJob): AutotuneJobView {
  const { samples, ...rest } = job;
  return {
    minerId: rest.minerId,
    minerName: rest.minerName,
    modelId: rest.modelId,
    goal: rest.goal,
    powerLimitW: rest.powerLimitW,
    state: rest.state,
    endState: rest.endState,
    reason: rest.reason,
    reasonEn: rest.reasonEn,
    startedAt: rest.startedAt,
    endedAt: rest.endedAt,
    phaseSince: rest.phaseSince,
    original: rest.original,
    target: rest.target,
    baseline: rest.baseline,
    points: rest.points,
    best: rest.best,
    offlineSince: rest.offlineSince,
    restoreFailed: rest.restoreFailed,
    live: samples[samples.length - 1],
    phaseEndsAt: phaseEnd(job),
    estimateSteps: estimateSteps(MINER_MODELS[job.modelId], job.goal),
  };
}

export function listAutotune(orgId: string): AutotuneJobView[] {
  return Object.values(store().jobs)
    .filter((job) => job.orgId === orgId)
    .sort((a, b) => b.startedAt - a.startedAt)
    .map(toView);
}

/**
 * Tests fictifs pour DEMO_MODE (la flotte de demonstration n'a que des ASIC) :
 * un test termine sur une Gamma, un test en cours sur un NerdQAxe++.
 */
export function demoAutotuneJobs(now: number): AutotuneJobView[] {
  const point = (freqMHz: number, coreVoltageMV: number, hashrateTHs: number, powerW: number, asicC: number, status: AutotunePointStatus, ago: number): AutotunePoint => ({
    freqMHz, coreVoltageMV, hashrateTHs, powerW, jth: Math.round((powerW / hashrateTHs) * 100) / 100, asicC, vrC: asicC + 9,
    errorPct: status === 'unstable' ? 7.4 : 0.6, ratio: status === 'unstable' ? 0.9 : 0.98, status, ts: now - ago,
  });
  const gammaPoints = [
    point(425, 1000, 0.81, 10.6, 47, 'unstable', 95 * 60_000),
    point(425, 1020, 0.87, 11.0, 48, 'stable', 88 * 60_000),
    point(450, 1020, 0.92, 11.9, 49, 'stable', 80 * 60_000),
    point(475, 1020, 0.91, 12.6, 50, 'unstable', 73 * 60_000),
    point(475, 1040, 0.97, 13.0, 51, 'stable', 65 * 60_000),
    point(500, 1040, 1.01, 13.9, 52, 'stable', 58 * 60_000),
    point(525, 1040, 1.02, 14.6, 53, 'unstable', 51 * 60_000),
    point(525, 1060, 1.07, 15.0, 54, 'stable', 43 * 60_000),
  ];
  const best = gammaPoints[1];
  return [
    {
      minerId: 'demo-gamma', minerName: 'Bitaxe Gamma (démo)', modelId: 'gamma', goal: 'efficiency', powerLimitW: 25,
      state: 'done', endState: 'done', startedAt: now - 104 * 60_000, endedAt: now - 40 * 60_000, phaseSince: now - 40 * 60_000,
      original: { freqMHz: 490, coreVoltageMV: 1100 },
      baseline: point(490, 1100, 0.99, 15.2, 53, 'stable', 100 * 60_000),
      points: gammaPoints,
      best: { ...best, applyVoltageMV: best.coreVoltageMV + VOLT_MARGIN_MV },
      estimateSteps: estimateSteps(MINER_MODELS.gamma, 'efficiency'),
    },
    {
      minerId: 'demo-qaxe', minerName: 'NerdQAxe++ (démo)', modelId: 'nerdqaxe-pp', goal: 'hashrate', powerLimitW: 90,
      state: 'measuring', startedAt: now - 31 * 60_000, phaseSince: now - 2 * 60_000,
      original: { freqMHz: 490, coreVoltageMV: 1100 },
      baseline: point(490, 1100, 3.96, 63.4, 58, 'stable', 31 * 60_000),
      target: { freqMHz: 650, coreVoltageMV: 1130 },
      points: [
        point(600, 1110, 4.81, 70.2, 60, 'stable', 25 * 60_000),
        point(625, 1110, 4.62, 72.5, 61, 'unstable', 17 * 60_000),
        point(625, 1130, 5.02, 75.1, 62, 'stable', 9 * 60_000),
      ],
      live: { ts: now - 15_000, hashrateTHs: 5.2, powerW: 79.4, asicC: 63, vrC: 70, expectedTHs: 5.3, errorPct: 0.8 },
      phaseEndsAt: now + 4 * 60_000,
      estimateSteps: estimateSteps(MINER_MODELS['nerdqaxe-pp'], 'hashrate'),
    },
  ];
}
