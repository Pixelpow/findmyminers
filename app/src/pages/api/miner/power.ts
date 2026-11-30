/**
 * POST /api/miner/power — met un mineur en veille, l'arrete, ou le reprend.
 *
 * `idle` et `stopped` arretent la puce quand le firmware sait le faire (pause
 * d'AxeOS 2.15+, arret de la carte NerdQAxe), la descendent a son minimum
 * sinon, et tiennent jusqu'a ce que l'utilisateur reprenne la main : aucun
 * creneau ne les leve. `mining` relance la puce (une carte NerdQAxe coupee
 * redemarre) et rend les reglages d'avant la veille, ou le palier du planning
 * d'overclock s'il est actif. Une reprise pendant une veille programmee tient
 * jusqu'a la fin du creneau en cours, puis le calendrier reprend la main.
 * Reponse : { ok, minerId, mode, method } (`pause`, `shutdown` ou `slow`), et
 * `restarted` quand la reprise passe par un redemarrage.
 */
import type { NextApiRequest, NextApiResponse } from 'next';
import { readDashboardConfig, updateDashboardConfig } from '@/server/miner-config';
import { applyPowerMode, forgetAppliedState, scheduledIdleEndsAt, type MinerPowerMode } from '@/server/miner-power';
import { activeTierForSchedule } from '@/server/overclock-scheduler';
import { reportedChipType } from '@/server/hardware-limits';
import { lastKnownPause, lastKnownSettings, lastKnownShutdown } from '@/server/fleet-service';
import { tempoIdleStatus } from '@/server/tempo';
import { appendMinerEvent } from '@/server/event-history';
import { requireAuth } from '@/server/saas-auth';

const MODES: MinerPowerMode[] = ['mining', 'idle', 'stopped'];

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const { minerId, mode, frequencyMHz, coreVoltageMV } = req.body || {};
  if (typeof minerId !== 'string' || !MODES.includes(mode)) {
    return res.status(400).json({ error: 'minerId et mode (mining | idle | stopped) requis' });
  }

  // Demonstration : la veille est simulee en memoire, aucun mineur n'est contacte.
  if (process.env.DEMO_MODE === '1') {
    const { setDemoPower } = await import('@/server/demo-data');
    const method = setDemoPower(minerId, mode);
    if (method === null) return res.status(404).json({ error: 'Mineur inconnu' });
    if (method === 'unsupported') return res.status(400).json({ error: UNSUPPORTED });
    return res.status(200).json({
      ok: true,
      minerId,
      mode,
      method: mode === 'mining' ? undefined : method,
      restarted: mode === 'mining' && method === 'shutdown' ? true : undefined,
    });
  }

  const auth = await requireAuth(req, res);
  if (!auth) return;
  const orgId = auth.organization.id;

  const config = await readDashboardConfig(orgId);
  const miner = config.miners.find((m) => m.id === minerId);
  if (!miner) return res.status(404).json({ error: 'Mineur inconnu' });

  const stored = config.minerPower?.states?.[minerId];
  // En descendant, on retient les reglages du moment pour pouvoir les rendre :
  // ceux que le serveur a lui-meme releves, a defaut ceux du navigateur.
  const known = lastKnownSettings(orgId, minerId);
  const restore = mode === 'mining'
    ? undefined
    : stored?.restore ?? {
        frequencyMHz: known?.frequencyMHz ?? (Number(frequencyMHz) || undefined),
        coreVoltageMV: known?.coreVoltageMV ?? (Number(coreVoltageMV) || undefined),
      };

  const ocTier = mode === 'mining' && config.ocSchedule?.enabled && !config.vacationMode?.enabled
    ? activeTierForSchedule(config.ocSchedule)?.tier
    : undefined;

  // Les reglages d'avant une veille ralentie servent a la reprise, ou partent
  // juste avant de couper une carte NerdQAxe (elle redemarrera avec eux).
  const outcome = await applyPowerMode({
    miner,
    orgId,
    mode,
    chipType: reportedChipType(orgId, minerId),
    restore: stored?.restore,
    ocTier,
    paused: lastKnownPause(orgId, minerId),
    shutdown: lastKnownShutdown(orgId, minerId),
    method: stored?.method,
  });

  if (!outcome.ok) {
    return res.status(outcome.reason === 'unsupported' ? 400 : 502).json({
      error: outcome.reason === 'unsupported' ? UNSUPPORTED : outcome.reason || 'Échec de la commande',
    });
  }

  // Reprise pendant une veille programmee : elle tient jusqu'a la fin du
  // creneau (ou du jour Tempo) en cours, sinon le poll suivant la defaisait.
  let until: number | undefined;
  if (mode === 'mining') {
    const tempo = await tempoIdleStatus(config.minerPower?.tempo).catch(() => null);
    until = scheduledIdleEndsAt(config.minerPower, minerId, new Date(), Boolean(tempo?.idle), tempo?.until ?? undefined) ?? undefined;
  }

  // Une pause ne touche pas aux reglages : rien a retenir, sauf ceux d'une
  // veille ralentie precedente. Avant un arret, ceux-la ont deja ete rendus.
  const method = mode === 'mining' ? undefined : outcome.method;
  forgetAppliedState(orgId, minerId);
  await updateDashboardConfig({
    minerPower: {
      states: {
        [minerId]: {
          mode,
          since: Date.now(),
          by: 'user',
          restore: method === 'slow' ? restore : method === 'pause' ? stored?.restore : undefined,
          until,
          method,
        },
      },
    },
  }, orgId);

  await appendMinerEvent({
    ts: Date.now(),
    type: 'power',
    category: 'action',
    severity: 'info',
    minerId,
    minerName: miner.name,
    message: mode === 'mining' ? 'Resumed by user' : mode === 'idle' ? 'Set idle by user' : 'Stopped by user',
    metadata: method ? { method } : undefined,
  }, orgId);

  res.status(200).json({ ok: true, minerId, mode, method, restarted: outcome.restarted });
}

const UNSUPPORTED = 'Ce mineur ne permet pas de régler sa fréquence : la mise en veille lui est impossible.';
