/**
 * GET /api/miner/status?minerId=… — etat detaille d'un mineur (fiche mineur).
 *
 * Chaque mineur est lu par SON driver (AxeOS, ThorOS, Antminer, Whatsminer) :
 * avant, la route tentait d'abord cinq commandes cgminer, puis AxeOS sur le
 * port 80, quel que soit le mineur. Un THOR X1 y apparaissait donc toujours
 * hors ligne, un Antminer a 0 TH/s, et chaque ESP32 recevait des connexions
 * TCP parasites toutes les 6 s. Seuls les mineurs cgminer generiques (Avalon)
 * gardent la lecture cgminer detaillee, qui alimente leurs reglages rapides.
 *
 * La reponse garde la forme cgminer (summary, pools, hardware) que la fiche
 * attend. Les alertes, elles, sont evaluees par la boucle serveur.
 */
import { NextApiRequest, NextApiResponse } from 'next';
import { getMinerById, MinerNotFoundError, type MinerNode } from '@/server/miner-config';
import { sendCgminerCommand } from '@/server/cgminer';
import { pollAxeOs } from '@/server/axeos';
import { getDriverForMiner, normaliseName, type PollResult } from '@/server/drivers';
import { appendTelemetry, readLatestTelemetry, readRecentTelemetry, type MinerSnapshot } from '@/server/telemetry-store';
import { requireAuth } from '@/server/saas-auth';
import { computeMaintenanceInsights } from '@/server/maintenance-insights';
import { extractAccountKeyFromMiningData, readMinerDiffSummary, recordDiffSample } from '@/server/miner-diff-db';
import { notifyRecordDiffChanges } from '@/server/push-notifications';
import { rememberChipType } from '@/server/hardware-limits';

const OFFLINE_COOLDOWN_MS = 20_000;
const offlineCooldownByMiner = new Map<string, number>();

function parseMMID0(mmId0String: string) {
    const parsed: Record<string, string> = {};
    // MM ID0 format: Key[Value] Key2[Value2]
    const matches = mmId0String.match(/([a-zA-Z0-9_]+)\[(.*?)\]/g);
    if (matches) {
        matches.forEach((m) => {
            const kv = m.match(/([a-zA-Z0-9_]+)\[(.*?)\]/);
            if (kv) parsed[kv[1]] = kv[2];
        });
    }
    return parsed;
}

function toNumber(value: unknown): number | null {
    if (value === null || value === undefined || value === '') return null;
    const num = Number(value);
    return Number.isFinite(num) ? num : null;
}

function extractThermalFromDevs(devsData: any[]): { tempAvg: number; tempMax: number; fanRpm: number } {
    const temps: number[] = [];
    const fans: number[] = [];

    for (const dev of devsData || []) {
        for (const key of Object.keys(dev || {})) {
            if (/^Temperature|^Temp\d*|^Chip\s*Temp/i.test(key)) {
                const v = toNumber(dev[key]);
                if (v !== null && v > 0) temps.push(v);
            }
            if (/Fan|RPM/i.test(key)) {
                const v = toNumber(dev[key]);
                if (v !== null && v > 0) fans.push(v);
            }
        }
    }

    return {
        tempAvg: temps.length ? temps.reduce((a, b) => a + b, 0) / temps.length : 0,
        tempMax: temps.length ? Math.max(...temps) : 0,
        fanRpm: fans.length ? Math.max(...fans) : 0,
    };
}

/** Reponse « hors ligne » a partir de la derniere mesure connue. */
async function buildOfflinePayload(miner: MinerNode, orgId: string, lang: 'fr' | 'en', reason: string) {
    const [latest, recent] = await Promise.all([
        readLatestTelemetry(miner.id, orgId),
        readRecentTelemetry(miner.id, orgId, 200),
    ]);
    const maintenanceInsights = computeMaintenanceInsights(recent, lang);
    const diffRecords = readMinerDiffSummary(orgId, miner.id);

    return {
        miner,
        offline: true,
        source: latest ? 'telemetry-cache' : 'offline-no-cache',
        summary: {
            'MHS 1m': (latest?.hashrateTHs ?? 0) * 1_000_000,
            Accepted: latest?.accepted ?? 0,
            Rejected: latest?.rejected ?? 0,
            Stale: latest?.stale ?? 0,
            'Best Share': latest?.bestShare ?? 0,
            'Difficulty Accepted': latest?.diffAccepted ?? 0,
            'Difficulty Rejected': latest?.diffRejected ?? 0,
            'Hardware Errors': latest?.hardwareErrors ?? 0,
            Elapsed: 0,
        },
        devs: [],
        pools: [{
            Status: latest?.poolAlive ? 'Alive' : 'Dead',
            'Stratum Active': Boolean(latest?.poolAlive),
            'Last Share Difficulty': latest?.lastDiff ?? 0,
        }],
        // Pas de consommation inventee pour un mineur qu'on ne joint pas.
        hardware: { TAvg: latest?.tempAvg ?? 0, TMax: latest?.tempMax ?? 0, FanR: 0, PowerW: null },
        rawStats: {
            lastTelemetryTs: latest?.ts,
            fallbackReason: reason,
            cacheAvailable: Boolean(latest),
        },
        maintenanceInsights,
        diffRecords,
    };
}

type LiveReading = {
    source: string;
    snapshot: MinerSnapshot;
    model?: string;
    firmware?: string;
    description?: string;
    summary: Record<string, unknown>;
    pools: Array<Record<string, unknown>>;
    devs: unknown[];
    hardware: Record<string, unknown>;
    rawStats: unknown;
    accountKey: string;
    poolUrl: string;
    chipType?: string;
};

/** Mineur cgminer generique (Avalon…) : lecture detaillee, pour ses reglages rapides. */
async function readCgminer(miner: MinerNode): Promise<LiveReading | null> {
    const [summary, devs, stats, pools, version] = await Promise.all([
        sendCgminerCommand(miner.ip, miner.port, 'summary').catch(() => null),
        sendCgminerCommand(miner.ip, miner.port, 'devs').catch(() => null),
        sendCgminerCommand(miner.ip, miner.port, 'stats').catch(() => null),
        sendCgminerCommand(miner.ip, miner.port, 'pools').catch(() => null),
        sendCgminerCommand(miner.ip, miner.port, 'version').catch(() => null),
    ]);
    const summaryData = summary?.SUMMARY?.[0];
    if (!summaryData) return null;

    const versionData = version?.VERSION?.[0] ?? {};
    const rawModel = String(versionData.Model || versionData.MODEL || '').trim();
    const rawDesc = String(versionData.Description || versionData.DESC || '').trim();
    const rawFw = String(versionData.FW || versionData.Firmware || versionData.CGMiner || '').trim();

    const minerStats = stats?.STATS?.[0] ?? {};
    const hardwareDetails: Record<string, string> = minerStats['MM ID0'] ? parseMMID0(minerStats['MM ID0']) : {};
    const devsData = devs?.DEVS || [];
    const devThermal = extractThermalFromDevs(devsData);
    const poolsData = pools?.POOLS || [];
    const activePool = poolsData.find((pool: any) => pool['Stratum Active']) || poolsData[0];

    const tempAvg = toNumber(hardwareDetails.TAvg) ?? (devThermal.tempAvg || 0);
    const tempMax = toNumber(hardwareDetails.TMax) ?? (devThermal.tempMax || tempAvg || 0);
    const fanRpm = toNumber(hardwareDetails.FanR) ?? devThermal.fanRpm;
    // MPO est la consommation mesuree par l'Avalon. Sans elle, on ne devine rien.
    const powerW = toNumber(hardwareDetails.MPO) ?? 0;
    const hashrateTHs = summaryData['MHS 1m'] ? summaryData['MHS 1m'] / 1_000_000 : 0;

    return {
        source: 'cgminer',
        model: normaliseName(rawModel, rawDesc, rawFw) || rawModel || undefined,
        firmware: rawFw || undefined,
        description: rawDesc || undefined,
        summary: summaryData,
        pools: poolsData,
        devs: devsData,
        hardware: { ...hardwareDetails, TAvg: tempAvg, TMax: tempMax, FanR: fanRpm, PowerW: powerW || null },
        rawStats: minerStats,
        accountKey: extractAccountKeyFromMiningData({ activePool, fallbackPoolUrl: activePool?.URL || '' }),
        poolUrl: activePool?.URL || '',
        snapshot: {
            ts: Date.now(),
            hashrateTHs,
            tempAvg,
            tempMax,
            powerW,
            bestShare: summaryData['Best Share'] || 0,
            lastDiff: activePool?.['Last Share Difficulty'] || 0,
            diffAccepted: summaryData['Difficulty Accepted'] || 0,
            diffRejected: summaryData['Difficulty Rejected'] || 0,
            stale: summaryData.Stale || 0,
            rejected: summaryData.Rejected || 0,
            accepted: summaryData.Accepted || 0,
            hardwareErrors: summaryData['Hardware Errors'] || 0,
            poolAlive: poolsData.some((pool: any) => pool.Status === 'Alive' && pool['Stratum Active'] === true),
        },
    };
}

/** Reponse au format cgminer construite a partir d'un poll de driver. */
function fromPollResult(result: PollResult, raw: unknown): LiveReading {
    const s = result.snapshot;
    return {
        source: result.source,
        snapshot: s,
        model: result.model,
        firmware: result.firmware,
        description: result.chipType || undefined,
        chipType: result.chipType || undefined,
        summary: {
            'MHS 1m': s.hashrateTHs * 1_000_000,
            Accepted: s.accepted,
            Rejected: s.rejected,
            Stale: s.stale,
            'Best Share': s.bestShare,
            'Difficulty Accepted': s.diffAccepted,
            'Difficulty Rejected': s.diffRejected,
            'Hardware Errors': s.hardwareErrors,
            Elapsed: result.uptime || 0,
        },
        pools: [{
            URL: result.poolUrl || '',
            Status: s.poolAlive ? 'Alive' : 'Dead',
            'Stratum Active': s.poolAlive,
            'Last Share Difficulty': s.lastDiff,
        }],
        devs: [],
        hardware: { TAvg: s.tempAvg, TMax: s.tempMax, FanR: result.fanRpm || 0, PowerW: s.powerW > 0 ? s.powerW : null },
        rawStats: raw ?? {},
        accountKey: result.accountKey || '',
        poolUrl: result.poolUrl || '',
    };
}

async function readMiner(miner: MinerNode): Promise<LiveReading | null> {
    switch (miner.protocol) {
        case 'axeos': {
            // Meme lecture que le driver AxeOS, avec la reponse brute que la
            // fiche affiche (frequence, tension, puce…).
            const port = miner.port && miner.port !== 4028 ? miner.port : 80;
            const axe = await pollAxeOs(miner.ip, port, 5000);
            if (!axe) return null;
            return fromPollResult({
                snapshot: axe.snapshot,
                source: 'axeos',
                model: axe.model,
                firmware: axe.firmware,
                chipType: axe.chipType || undefined,
                poolUrl: axe.poolUrl,
                accountKey: axe.accountKey,
                fanRpm: axe.fanRpm || undefined,
                frequencyMHz: axe.frequencyMHz || undefined,
                coreVoltageMV: axe.coreVoltageMV || undefined,
                uptime: axe.uptime || undefined,
            }, axe.raw);
        }
        case 'thoros':
        case 'antminer':
        case 'whatsminer': {
            const result = await getDriverForMiner(miner).poll(miner.ip, miner.port);
            return result ? fromPollResult(result, null) : null;
        }
        case 'cgminer':
            return readCgminer(miner);
        default: {
            // Ancienne configuration sans protocole : cgminer, puis AxeOS.
            const cg = await readCgminer(miner);
            if (cg) return cg;
            const axe = await pollAxeOs(miner.ip, 80, 5000);
            if (!axe) return null;
            return fromPollResult({
                snapshot: axe.snapshot,
                source: 'axeos',
                model: axe.model,
                firmware: axe.firmware,
                chipType: axe.chipType || undefined,
                poolUrl: axe.poolUrl,
                accountKey: axe.accountKey,
                fanRpm: axe.fanRpm || undefined,
                uptime: axe.uptime || undefined,
            }, axe.raw);
        }
    }
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
    if (req.method !== 'GET') {
        return res.status(405).json({ error: 'Method not allowed' });
    }

    // Mode démo : un statut fictif, sans jamais contacter de machine.
    if (process.env.DEMO_MODE === '1') {
        const { demoMinerStatus } = await import('@/server/demo-data');
        const demo = demoMinerStatus(String(req.query.minerId || ''));
        return demo ? res.status(200).json(demo) : res.status(404).json({ error: 'Unknown demo miner' });
    }

    const auth = await requireAuth(req, res);
    if (!auth) return;

    const orgId = auth.organization.id;
    // Langue de l'interface, pour le diagnostic de maintenance (anglais par défaut).
    const lang = req.query.lang === 'fr' ? 'fr' : 'en';
    const requestedMinerId = typeof req.query.minerId === 'string' ? req.query.minerId : undefined;
    let miner: MinerNode | null = null;

    try {
        miner = await getMinerById(requestedMinerId, orgId);

        const cooldownKey = `${orgId}:${miner.id}`;
        if (Date.now() < (offlineCooldownByMiner.get(cooldownKey) || 0)) {
            return res.status(200).json(await buildOfflinePayload(miner, orgId, lang,'Miner in offline cooldown window'));
        }

        const live = await readMiner(miner);
        if (!live) {
            offlineCooldownByMiner.set(cooldownKey, Date.now() + OFFLINE_COOLDOWN_MS);
            return res.status(200).json(await buildOfflinePayload(miner, orgId, lang,`${getDriverForMiner(miner).label} unreachable`));
        }
        offlineCooldownByMiner.delete(cooldownKey);
        rememberChipType(orgId, miner.id, live.chipType);

        await appendTelemetry(miner.id, live.snapshot, orgId);
        const diffChanges = recordDiffSample({
            orgId,
            minerId: miner.id,
            minerName: miner.name,
            accountKey: live.accountKey,
            poolUrl: live.poolUrl,
            source: live.source,
            bestDiff: live.snapshot.bestShare,
            lastDiff: live.snapshot.lastDiff,
            diffAccepted: live.snapshot.diffAccepted,
            diffRejected: live.snapshot.diffRejected,
            ts: live.snapshot.ts,
        });
        await notifyRecordDiffChanges(orgId, diffChanges);

        const recent = await readRecentTelemetry(miner.id, orgId, 200);

        res.status(200).json({
            miner,
            model: live.model,
            firmware: live.firmware,
            description: live.description,
            source: live.source,
            summary: live.summary,
            devs: live.devs,
            pools: live.pools,
            hardware: live.hardware,
            rawStats: live.rawStats,
            maintenanceInsights: computeMaintenanceInsights(recent, lang),
            diffRecords: readMinerDiffSummary(orgId, miner.id),
        });
    } catch (error: any) {
        if (error instanceof MinerNotFoundError) {
            return res.status(404).json({ error: error.message });
        }
        if (!miner) {
            return res.status(500).json({ error: error.message || 'Failed to fetch data from miner' });
        }
        offlineCooldownByMiner.set(`${orgId}:${miner.id}`, Date.now() + OFFLINE_COOLDOWN_MS);
        return res.status(200).json(await buildOfflinePayload(miner, orgId, lang,error.message || 'Direct miner access failed'));
    }
}
