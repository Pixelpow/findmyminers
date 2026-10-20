/**
 * Mise a jour de firmware en DEMO_MODE (route /api/miner/firmware-update et
 * pastilles de /api/miner/firmware). Les petits mineurs de la demonstration
 * passent par les memes regles que les vrais (planWith), avec des donnees
 * figees a la place du mineur, de GitHub et de la table des cartes d'AxeOS.
 * Aucune machine n'est contactee et rien n'est ecrit sur le disque : la mise a
 * jour avance avec le temps, puis la version du mineur de demo change en memoire.
 */
import type { NextApiRequest, NextApiResponse } from 'next';
import { DEMO_FLEET, demoFirmwareOf, pushDemoEvent, setDemoFirmware } from '@/server/demo-data';
import { planWith, type BoardEntry, type DeviceInfo, type Msg, type OtaJob, type OtaPlan, type OtaStep, type PlanSources } from '@/server/firmware-ota';
import { familyOf, parseVersion, pickUpdate, type Family, type FirmwareStatus, type RepoReleases } from '@/server/firmware-releases';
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
  ['601', { family: 'Gamma', asics: ['BM1370'] }],
  ['602', { family: 'Gamma', asics: ['BM1370'] }],
  ['801', { family: 'GammaTurbo', asics: ['BM1370'] }],
]);

/** Ce que chaque petit mineur de la demonstration repondrait sur /api/system/info. */
const DEMO_DEVICES: Record<string, Omit<DeviceInfo, 'version'>> = {
  'demo-bitaxe-gamma': { boardVersion: '601', asicModel: 'BM1370', otp: false, uptime: 87_000 },
  'demo-nerdqaxe': { deviceModel: 'NerdQAxe++', asicModel: 'BM1370', otp: false, uptime: 46_000 },
  'demo-bitaxe-serpentx': { boardVersion: '601', asicModel: 'BM1370', otp: false, uptime: 201_000, dualPoolRatio: 50 },
  'demo-gamma-gt': { boardVersion: '800', asicModel: 'BM1370', otp: false, uptime: 87_000 },
};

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

/** Pastilles de mise a jour des mineurs de demonstration (pour /api/miner/firmware). */
export function demoFirmwareStatuses(): Record<string, FirmwareStatus> {
  const out: Record<string, FirmwareStatus> = {};
  for (const entry of DEMO_FLEET.fleet) {
    const firmware = demoFirmwareOf(entry.id);
    const family = familyOf(entry.model, firmware);
    const current = parseVersion(firmware || '');
    if (!firmware || !family || !current) continue;
    const update = pickUpdate(current, DEMO_RELEASES[family.id]);
    out[entry.id] = update
      ? { current: firmware, family: family.label, update: update.kind, latest: update.release.tag, latestUrl: update.release.url }
      : { current: firmware, family: family.label, update: 'none' };
  }
  return out;
}

/* ---------- mise a jour simulee ---------- */

type DemoJob = OtaJob & { schedule: Array<{ step: OtaStep; until: number }>; finalized: boolean };

function jobs(): Map<string, DemoJob> {
  const shared = globalThis as typeof globalThis & { __fmmDemoOta?: Map<string, DemoJob> };
  shared.__fmmDemoOta ??= new Map();
  return shared.__fmmDemoOta;
}

const KEEP_FINISHED_MS = 60 * 60 * 1000;

/** Fait avancer la mise a jour simulee d'apres l'heure ; a la fin, la version change. */
function advance(job: DemoJob): OtaJob {
  const now = Date.now();
  if (!job.finalized) {
    const index = job.schedule.findIndex((slot) => now < slot.until);
    if (index >= 0) {
      const slot = job.schedule[index];
      const from = index > 0 ? job.schedule[index - 1].until : job.startedAt;
      job.step = slot.step;
      job.progress = slot.step === 'upload-www' || slot.step === 'upload-firmware' ? Math.min(1, (now - from) / (slot.until - from)) : undefined;
    } else {
      job.finalized = true;
      job.step = 'done';
      job.progress = undefined;
      job.finishedAt = job.schedule[job.schedule.length - 1].until;
      job.result = msg(`${job.to} installée : le mineur a redémarré dessus.`, `${job.to} installed: the miner restarted on it.`);
      setDemoFirmware(job.minerId, job.to);
      pushDemoEvent({
        ts: job.finishedAt,
        type: 'firmware-updated',
        category: 'action',
        severity: 'success',
        minerId: job.minerId,
        minerName: job.minerName,
        message: `Firmware updated: ${job.from} → ${job.to}, version checked after the reboot.`,
        metadata: { from: job.from, to: job.to, messageFr: `Firmware mis à jour : ${job.from} → ${job.to}, version vérifiée après le redémarrage.` },
      });
    }
    job.updatedAt = now;
  }
  const { schedule: _schedule, finalized: _finalized, ...view } = job;
  void _schedule;
  void _finalized;
  return { ...view };
}

function runningJob(): OtaJob | null {
  for (const job of jobs().values()) {
    const view = advance(job);
    if (view.step !== 'done' && view.step !== 'error') return view;
  }
  return null;
}

function jobOf(minerId: string): OtaJob | null {
  const job = jobs().get(minerId);
  if (!job) return null;
  const view = advance(job);
  if (view.finishedAt && Date.now() - view.finishedAt > KEEP_FINISHED_MS) return null;
  return view;
}

function start(miner: MinerNode, plan: OtaPlan): OtaJob {
  const now = Date.now();
  const files = plan.files ?? [];
  const steps: Array<{ step: OtaStep; ms: number }> = [
    { step: 'download', ms: 2500 },
    { step: 'verify', ms: 1200 },
    ...(files.some((file) => file.kind === 'www') ? [{ step: 'upload-www' as const, ms: 4000 }] : []),
    { step: 'upload-firmware', ms: 6000 },
    { step: 'reboot', ms: 7000 },
  ];
  let at = now;
  const schedule = steps.map(({ step, ms }) => ({ step, until: (at += ms) }));
  const job: DemoJob = {
    minerId: miner.id,
    minerName: miner.name,
    family: plan.family ?? '',
    board: plan.board,
    from: plan.current ?? '',
    to: plan.target ?? '',
    files,
    step: 'download',
    startedAt: now,
    updatedAt: now,
    schedule,
    finalized: false,
  };
  jobs().set(miner.id, job);
  pushDemoEvent({
    ts: now,
    type: 'firmware-update',
    category: 'action',
    severity: 'info',
    minerId: miner.id,
    minerName: miner.name,
    message: `Firmware update started: ${job.from} → ${job.to}.`,
    metadata: { from: job.from, to: job.to, messageFr: `Mise à jour du firmware lancée : ${job.from} → ${job.to}.` },
  });
  return advance(job);
}

const refuse = (res: NextApiResponse, status: number, text: Msg) => res.status(status).json({ error: text.fr, errorEn: text.en });

/** Meme contrat que la vraie route, pour les mineurs de demonstration. */
export async function handleDemoFirmwareUpdate(req: NextApiRequest, res: NextApiResponse) {
  if (req.method === 'GET') {
    const minerId = typeof req.query.minerId === 'string' ? req.query.minerId : '';
    const miner = demoMiner(minerId);
    if (!miner) return res.status(404).json({ error: 'Mineur introuvable dans la flotte.' });
    const job = jobOf(minerId);
    if (req.query.jobOnly === '1') return res.status(200).json({ job, running: runningJob() });
    const plan: OtaPlan = job && job.step !== 'done' && job.step !== 'error'
      ? { minerId, supported: true, ok: false, reason: msg('Mise à jour en cours.', 'Update in progress.') }
      : await planWith(miner, DEMO_SOURCES);
    return res.status(200).json({ plan, job, running: runningJob() });
  }

  const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
  const minerId = typeof body.minerId === 'string' ? body.minerId : '';
  const current = typeof body.current === 'string' ? body.current : '';
  const target = typeof body.target === 'string' ? body.target : '';
  if (!minerId || !current || !target) return refuse(res, 400, msg('minerId, current et target requis.', 'minerId, current and target are required.'));
  const miner = demoMiner(minerId);
  if (!miner) return res.status(404).json({ error: 'Mineur introuvable dans la flotte.' });
  const running = runningJob();
  if (running) {
    return refuse(res, 409, msg(`Une mise à jour est déjà en cours (${running.minerName}) : une seule à la fois.`, `An update is already running (${running.minerName}): one at a time.`));
  }
  const plan = await planWith(miner, DEMO_SOURCES);
  if (!plan.ok || !plan.current || !plan.target) return refuse(res, plan.supported ? 409 : 400, plan.reason ?? msg('Mise à jour impossible.', 'Update not possible.'));
  if (plan.current !== current || plan.target !== target) {
    return refuse(res, 409, msg(
      `Le mineur ou la version proposée a changé (${plan.current} → ${plan.target}) : vérifie puis relance.`,
      `The miner or the offered version changed (${plan.current} → ${plan.target}): check, then start again.`,
    ));
  }
  if (plan.fork && body.allowFork !== true) {
    return refuse(res, 400, msg(`${plan.fork} est un firmware dérivé : confirme explicitement son remplacement.`, `${plan.fork} is a derived firmware: confirm its replacement explicitly.`));
  }
  return res.status(202).json({ job: start(miner, plan) });
}
