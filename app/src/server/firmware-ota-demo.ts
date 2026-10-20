/**
 * Mise a jour de firmware en DEMO_MODE (routes /api/miner/firmware-update et
 * /api/miner/firmware-series, pastilles de /api/miner/firmware). Les petits
 * mineurs de la demonstration passent par les memes regles que les vrais
 * (planWith), avec des donnees figees a la place du mineur, de GitHub et de la
 * table des cartes d'AxeOS. Aucune machine n'est contactee et rien n'est ecrit
 * sur le disque : la mise a jour avance avec le temps, puis la version du
 * mineur de demo change en memoire. BITAXE-SUPRA refuse toujours l'image, pour
 * montrer un echec et l'arret d'une serie.
 */
import type { NextApiRequest, NextApiResponse } from 'next';
import { DEMO_FLEET, demoFirmwareOf, pushDemoEvent, setDemoFirmware } from '@/server/demo-data';
import { planWith, type DeviceInfo, type Msg, type OtaJob, type OtaPlan, type OtaSeries, type OtaStep, type PlanSources } from '@/server/firmware-ota';
import { firmwareStatuses, type BoardEntry, type Family, type FirmwareStatus, type RepoReleases } from '@/server/firmware-releases';
import type { MinerNode } from '@/server/miner-config';

const msg = (fr: string, en: string): Msg => ({ fr, en });
/** Empreinte factice : en demonstration, rien n'est telecharge. */
const DEMO_SHA = '0'.repeat(64);

/** Les dernieres versions publiees, telles que GitHub les donnait en octobre 2026. */
const DEMO_RELEASES: Record<Family['id'], RepoReleases> = {
  axeos: {
    stable: {
      tag: 'v2.15.3',
      url: 'https://github.com/bitaxeorg/ESP-Miner/releases/tag/v2.15.3',
      prerelease: false,
      assets: [{ name: 'esp-miner.bin', size: 2_711_840, sha256: DEMO_SHA, url: '' }],
    },
  },
  nerdqaxe: {
    stable: {
      tag: 'v1.1.0.1',
      url: 'https://github.com/shufps/ESP-Miner-NerdQAxePlus/releases/tag/v1.1.0.1',
      prerelease: false,
      assets: [
        { name: 'www.bin', size: 3_145_728, sha256: DEMO_SHA, url: '' },
        { name: 'esp-miner-NerdQAxe++.bin', size: 3_418_224, sha256: DEMO_SHA, url: '' },
      ],
    },
  },
};

/** Cartes d'AxeOS v2.15.3 utiles ici : la 800 des premiers GT n'y est plus. */
const DEMO_BOARDS = new Map<string, BoardEntry>([
  ['401', { family: 'Supra', asics: ['BM1368'] }],
  ['601', { family: 'Gamma', asics: ['BM1370'] }],
  ['602', { family: 'Gamma', asics: ['BM1370'] }],
  ['801', { family: 'GammaTurbo', asics: ['BM1370'] }],
]);

/** Ce que chaque petit mineur de la demonstration repondrait sur /api/system/info. */
const DEMO_DEVICES: Record<string, Omit<DeviceInfo, 'version'>> = {
  'demo-bitaxe-gamma': { boardVersion: '601', asicModel: 'BM1370', otp: false, uptime: 87_000 },
  'demo-bitaxe-supra': { boardVersion: '401', asicModel: 'BM1368', otp: false, uptime: 52_000 },
  'demo-nerdqaxe': { deviceModel: 'NerdQAxe++', asicModel: 'BM1370', otp: false, uptime: 46_000 },
  'demo-bitaxe-serpentx': { boardVersion: '601', asicModel: 'BM1370', otp: false, uptime: 201_000, dualPoolRatio: 50 },
  'demo-gamma-gt': { boardVersion: '800', asicModel: 'BM1370', otp: false, uptime: 87_000 },
};

/** Mineurs dont la mise a jour simulee echoue : le mineur refuse l'image. */
const DEMO_FAILS = new Set(['demo-bitaxe-supra']);

const DEMO_SOURCES: PlanSources = {
  readDevice: async (miner) => {
    const device = DEMO_DEVICES[miner.id];
    const version = demoFirmwareOf(miner.id);
    return device && version ? { ...device, version } : null;
  },
  releases: async (family) => DEMO_RELEASES[family.id],
  boards: async (tag) => (tag === DEMO_RELEASES.axeos.stable?.tag ? DEMO_BOARDS : null),
};

function demoMiner(minerId: string): MinerNode | null {
  const entry = DEMO_FLEET.fleet.find((m) => m.id === minerId);
  if (!entry) return null;
  return { id: entry.id, name: entry.name, ip: entry.ip, port: entry.port, enabled: true, model: entry.model, protocol: 'protocol' in entry ? entry.protocol : undefined };
}

/** Pastilles de mise a jour des mineurs de demonstration (pour /api/miner/firmware), memes regles qu'en vrai. */
export function demoFirmwareStatuses(): Promise<Record<string, FirmwareStatus>> {
  const miners = DEMO_FLEET.fleet.map((entry) => ({
    id: entry.id,
    model: entry.model,
    firmware: demoFirmwareOf(entry.id),
    boardVersion: DEMO_DEVICES[entry.id]?.boardVersion,
  }));
  return firmwareStatuses(miners, { releases: DEMO_SOURCES.releases, boards: DEMO_SOURCES.boards });
}

/* ---------- mise a jour simulee ---------- */

type DemoJob = OtaJob & { schedule: Array<{ step: OtaStep; until: number }>; finalized: boolean; failAt?: number };

function jobs(): Map<string, DemoJob> {
  const shared = globalThis as typeof globalThis & { __fmmDemoOta?: Map<string, DemoJob> };
  shared.__fmmDemoOta ??= new Map();
  return shared.__fmmDemoOta;
}

const KEEP_FINISHED_MS = 60 * 60 * 1000;

/** Fin de la mise a jour simulee : version changee et journal, ou echec explique. */
function finish(job: DemoJob, ok: boolean, at: number): void {
  const result = ok
    ? msg(`${job.to} installée : le mineur a redémarré dessus.`, `${job.to} installed: the miner restarted on it.`)
    : msg(
      `Le mineur a refusé esp-miner.bin (HTTP 500 « Validation / Activation Error »). Le nouveau firmware n’a pas été activé : le mineur garde ${job.from}. Relance la mise à jour.`,
      `The miner rejected esp-miner.bin (HTTP 500 “Validation / Activation Error”). The new firmware was not activated: the miner keeps ${job.from}. Run the update again.`,
    );
  Object.assign(job, { finalized: true, step: ok ? 'done' : 'error', progress: undefined, finishedAt: at, result });
  if (ok) setDemoFirmware(job.minerId, job.to);
  pushDemoEvent({
    ts: at,
    type: ok ? 'firmware-updated' : 'firmware-update-failed',
    category: 'action',
    severity: ok ? 'success' : 'critical',
    minerId: job.minerId,
    minerName: job.minerName,
    message: ok ? `Firmware updated: ${job.from} → ${job.to}, version checked after the reboot.` : `Firmware update failed (${job.from} → ${job.to}): ${result.en}`,
    metadata: {
      from: job.from,
      to: job.to,
      messageFr: ok
        ? `Firmware mis à jour : ${job.from} → ${job.to}, version vérifiée après le redémarrage.`
        : `Échec de la mise à jour du firmware (${job.from} → ${job.to}) : ${result.fr}`,
    },
  });
}

/** Fait avancer la mise a jour simulee d'apres l'heure. */
function advance(job: DemoJob): OtaJob {
  const now = Date.now();
  if (!job.finalized) {
    if (job.failAt !== undefined && now >= job.failAt) {
      finish(job, false, job.failAt);
    } else {
      const index = job.schedule.findIndex((slot) => now < slot.until);
      if (index >= 0) {
        const slot = job.schedule[index];
        const from = index > 0 ? job.schedule[index - 1].until : job.startedAt;
        job.step = slot.step;
        job.progress = slot.step === 'upload-www' || slot.step === 'upload-firmware' ? Math.min(1, (now - from) / (slot.until - from)) : undefined;
      } else {
        finish(job, true, job.schedule[job.schedule.length - 1].until);
      }
    }
    job.updatedAt = now;
  }
  const { schedule: _schedule, finalized: _finalized, failAt: _failAt, ...view } = job;
  void _schedule;
  void _finalized;
  void _failAt;
  return { ...view };
}

/** Lance la mise a jour simulee d'un mineur, a l'instant `at`. */
function start(miner: MinerNode, plan: OtaPlan, at = Date.now()): DemoJob {
  const files = plan.files ?? [];
  const fails = DEMO_FAILS.has(miner.id);
  const steps: Array<{ step: OtaStep; ms: number }> = [
    { step: 'download', ms: 2500 },
    { step: 'verify', ms: 1200 },
    ...(files.some((file) => file.kind === 'www') ? [{ step: 'upload-www' as const, ms: 4000 }] : []),
    { step: 'upload-firmware', ms: 6000 },
    // Le mineur qui refuse l'image echoue a la fin de l'envoi, sans redemarrer.
    ...(fails ? [] : [{ step: 'reboot' as const, ms: 7000 }]),
  ];
  let t = at;
  const schedule = steps.map(({ step, ms }) => ({ step, until: (t += ms) }));
  const job: DemoJob = {
    minerId: miner.id,
    minerName: miner.name,
    family: plan.family ?? '',
    board: plan.board,
    from: plan.current ?? '',
    to: plan.target ?? '',
    files,
    step: 'download',
    startedAt: at,
    updatedAt: at,
    schedule,
    finalized: false,
    failAt: fails ? t : undefined,
  };
  jobs().set(miner.id, job);
  pushDemoEvent({
    ts: at,
    type: 'firmware-update',
    category: 'action',
    severity: 'info',
    minerId: miner.id,
    minerName: miner.name,
    message: `Firmware update started: ${job.from} → ${job.to}.`,
    metadata: { from: job.from, to: job.to, messageFr: `Mise à jour du firmware lancée : ${job.from} → ${job.to}.` },
  });
  return job;
}

/* ---------- serie simulee ---------- */

type DemoSeries = OtaSeries & { miners: MinerNode[]; plans: OtaPlan[]; nextAt?: number };

/** Entre deux mineurs de la serie. */
const SERIES_GAP_MS = 1500;

function seriesBox(): { current: DemoSeries | null } {
  const shared = globalThis as typeof globalThis & { __fmmDemoOtaSeries?: { current: DemoSeries | null } };
  shared.__fmmDemoOtaSeries ??= { current: null };
  return shared.__fmmDemoOtaSeries;
}

/** Fait avancer la serie d'apres l'heure : chaque mineur part quand le precedent a fini. */
function advanceSeries(): DemoSeries | null {
  const series = seriesBox().current;
  if (!series || series.finishedAt) return series;
  const now = Date.now();
  for (const [index, item] of series.items.entries()) {
    if (item.status === 'done') continue;
    const startAt = index === 0 ? series.startedAt : series.nextAt;
    if (startAt === undefined || now < startAt) break;
    if (item.status === 'pending') {
      start(series.miners[index], series.plans[index], startAt);
      item.status = 'running';
    }
    const job = jobs().get(item.minerId);
    const view = job ? advance(job) : null;
    if (!view || (view.step !== 'done' && view.step !== 'error')) break;
    item.status = view.step === 'done' ? 'done' : 'error';
    item.result = view.result;
    if (item.status === 'error') {
      series.stoppedBy = item.minerName;
      for (const rest of series.items) if (rest.status === 'pending') rest.status = 'skipped';
      series.finishedAt = view.finishedAt ?? now;
      return series;
    }
    series.nextAt = (view.finishedAt ?? now) + SERIES_GAP_MS;
    if (index === series.items.length - 1) series.finishedAt = view.finishedAt ?? now;
  }
  return series;
}

function seriesView(series: DemoSeries | null): OtaSeries | null {
  if (!series) return null;
  if (series.finishedAt && Date.now() - series.finishedAt > KEEP_FINISHED_MS) return null;
  return {
    startedAt: series.startedAt,
    finishedAt: series.finishedAt,
    stoppedBy: series.stoppedBy,
    items: series.items.map((item) => {
      if (item.status !== 'running') return { ...item };
      const job = jobs().get(item.minerId);
      const view = job ? advance(job) : null;
      return { ...item, step: view?.step, progress: view?.progress, files: view?.files };
    }),
  };
}

const seriesActive = () => {
  const series = advanceSeries();
  return Boolean(series && !series.finishedAt);
};

function runningJob(): OtaJob | null {
  advanceSeries();
  for (const job of jobs().values()) {
    const view = advance(job);
    if (view.step !== 'done' && view.step !== 'error') return view;
  }
  return null;
}

function jobOf(minerId: string): OtaJob | null {
  advanceSeries();
  const job = jobs().get(minerId);
  if (!job) return null;
  const view = advance(job);
  if (view.finishedAt && Date.now() - view.finishedAt > KEEP_FINISHED_MS) return null;
  return view;
}

const refuse = (res: NextApiResponse, status: number, text: Msg) => res.status(status).json({ error: text.fr, errorEn: text.en });

const busy = (name?: string) => (name
  ? msg(`Une mise à jour est déjà en cours (${name}) : une seule à la fois.`, `An update is already running (${name}): one at a time.`)
  : msg('Une série de mises à jour est en cours : une seule chose à la fois.', 'A series of updates is running: one thing at a time.'));

/** Plan de demonstration ; « en cours » pendant la mise a jour du mineur. */
async function demoPlan(miner: MinerNode): Promise<OtaPlan> {
  const job = jobOf(miner.id);
  return job && job.step !== 'done' && job.step !== 'error'
    ? { minerId: miner.id, supported: true, ok: false, reason: msg('Mise à jour en cours.', 'Update in progress.') }
    : planWith(miner, DEMO_SOURCES);
}

/** Verifie un mineur comme la vraie route : plan valable, versions vues par l'utilisateur. */
async function checkedPlan(minerId: string, current: string, target: string, allowFork: boolean): Promise<{ miner: MinerNode; plan: OtaPlan } | Msg> {
  const miner = demoMiner(minerId);
  if (!miner) return msg('Mineur introuvable dans la flotte.', 'Miner not found in the fleet.');
  const plan = await planWith(miner, DEMO_SOURCES);
  if (!plan.ok || !plan.current || !plan.target) return plan.reason ?? msg('Mise à jour impossible.', 'Update not possible.');
  if (plan.current !== current || plan.target !== target) {
    return msg(
      `Le mineur ou la version proposée a changé (${plan.current} → ${plan.target}) : vérifie puis relance.`,
      `The miner or the offered version changed (${plan.current} → ${plan.target}): check, then start again.`,
    );
  }
  if (plan.fork && !allowFork) {
    return msg(`${plan.fork} est un firmware dérivé : confirme explicitement son remplacement.`, `${plan.fork} is a derived firmware: confirm its replacement explicitly.`);
  }
  return { miner, plan };
}

/** Meme contrat que la vraie route /api/miner/firmware-update, pour les mineurs de demonstration. */
export async function handleDemoFirmwareUpdate(req: NextApiRequest, res: NextApiResponse) {
  if (req.method === 'GET') {
    const minerId = typeof req.query.minerId === 'string' ? req.query.minerId : '';
    const miner = demoMiner(minerId);
    if (!miner) return res.status(404).json({ error: 'Mineur introuvable dans la flotte.' });
    const job = jobOf(minerId);
    if (req.query.jobOnly === '1') return res.status(200).json({ job, running: runningJob() });
    return res.status(200).json({ plan: await demoPlan(miner), job, running: runningJob() });
  }

  const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
  const minerId = typeof body.minerId === 'string' ? body.minerId : '';
  const current = typeof body.current === 'string' ? body.current : '';
  const target = typeof body.target === 'string' ? body.target : '';
  if (!minerId || !current || !target) return refuse(res, 400, msg('minerId, current et target requis.', 'minerId, current and target are required.'));
  const running = runningJob();
  if (running || seriesActive()) return refuse(res, 409, busy(running?.minerName));
  const checked = await checkedPlan(minerId, current, target, body.allowFork === true);
  if (!('plan' in checked)) return refuse(res, 409, checked);
  return res.status(202).json({ job: advance(start(checked.miner, checked.plan)) });
}

/** Meme contrat que la vraie route /api/miner/firmware-series, pour les mineurs de demonstration. */
export async function handleDemoFirmwareSeries(req: NextApiRequest, res: NextApiResponse) {
  if (req.method === 'GET') {
    const series = seriesView(advanceSeries());
    if (req.query.plans !== '1') return res.status(200).json({ series });
    const miners = DEMO_FLEET.fleet
      .filter((entry) => 'protocol' in entry && entry.protocol === 'axeos')
      .map((entry) => demoMiner(entry.id))
      .filter((miner): miner is MinerNode => Boolean(miner));
    const candidates = await Promise.all(miners.map(async (miner) => ({ minerId: miner.id, minerName: miner.name, plan: await demoPlan(miner) })));
    return res.status(200).json({ series, candidates });
  }

  const body = (req.body && typeof req.body === 'object' ? req.body : {}) as { items?: unknown };
  const items = (Array.isArray(body.items) ? body.items : []).map((item) => {
    const entry = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
    return {
      minerId: typeof entry.minerId === 'string' ? entry.minerId : '',
      current: typeof entry.current === 'string' ? entry.current : '',
      target: typeof entry.target === 'string' ? entry.target : '',
    };
  });
  if (!items.length || items.some((item) => !item.minerId || !item.current || !item.target)) {
    return refuse(res, 400, msg('items requis : [{ minerId, current, target }].', 'items required: [{ minerId, current, target }].'));
  }
  if (new Set(items.map((item) => item.minerId)).size !== items.length) return refuse(res, 400, msg('Un mineur figure deux fois dans la série.', 'A miner appears twice in the series.'));
  const running = runningJob();
  if (running || seriesActive()) return refuse(res, 409, busy(running?.minerName));

  // Toute la serie est verifiee avant le premier envoi.
  const checked: Array<{ miner: MinerNode; plan: OtaPlan }> = [];
  for (const item of items) {
    const result = await checkedPlan(item.minerId, item.current, item.target, false);
    if (!('plan' in result)) {
      const name = demoMiner(item.minerId)?.name ?? item.minerId;
      return refuse(res, 409, msg(`${name} : ${result.fr}`, `${name}: ${result.en}`));
    }
    checked.push(result);
  }
  const series: DemoSeries = {
    startedAt: Date.now(),
    items: checked.map(({ miner, plan }) => ({ minerId: miner.id, minerName: miner.name, from: plan.current ?? '', to: plan.target ?? '', status: 'pending' })),
    miners: checked.map(({ miner }) => miner),
    plans: checked.map(({ plan }) => plan),
  };
  seriesBox().current = series;
  return res.status(202).json({ series: seriesView(advanceSeries()) });
}
