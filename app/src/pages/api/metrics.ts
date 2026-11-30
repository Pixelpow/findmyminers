/**
 * GET /api/metrics
 * Les mesures en cours de la flotte, au format texte de Prometheus : de quoi
 * les lire depuis Home Assistant, Grafana ou tout outil qui sait interroger
 * une adresse. Lecture seule ; rien n'est envoye aux mineurs.
 */
import type { NextApiRequest, NextApiResponse } from 'next';
import { requireAuth } from '@/server/saas-auth';
import { getFleetPayload } from '@/server/fleet-service';
import { distinctNames } from '@/lib/miner-names';

const escapeLabel = (value: string) => value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, ' ');

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }
  const auth = await requireAuth(req, res);
  if (!auth) return;

  try {
    // Une mesure d'il y a moins de 30 s suffit : pas de poll materiel de plus.
    const payload = await getFleetPayload(auth.organization.id, { maxAgeMs: 30_000 });
    const names = distinctNames(payload.fleet);
    const lines: string[] = [];
    const metric = (name: string, help: string, rows: Array<[string, number | undefined]>) => {
      const present = rows.filter((row): row is [string, number] => typeof row[1] === 'number' && Number.isFinite(row[1]));
      if (!present.length) return;
      lines.push(`# HELP ${name} ${help}`, `# TYPE ${name} gauge`);
      for (const [labels, value] of present) lines.push(`${name}${labels} ${value}`);
    };
    const label = (id: string, fallback: string) => `{miner="${escapeLabel(names.get(id) ?? fallback)}",id="${escapeLabel(id)}"}`;
    const online = payload.fleet.filter((m) => m.online);

    metric('findmyminers_fleet_hashrate_ths', 'Hashrate de la flotte en TH/s', [['', payload.totals.hashrateTHs]]);
    metric('findmyminers_fleet_power_watts', 'Consommation de la flotte en watts', [['', payload.totals.powerW]]);
    metric('findmyminers_fleet_miners_online', 'Mineurs en ligne', [['', payload.totals.online]]);
    metric('findmyminers_fleet_miners_total', 'Mineurs suivis', [['', payload.totals.miners]]);
    metric('findmyminers_miner_online', '1 si le mineur repond, 0 sinon', payload.fleet.map((m) => [label(m.id, m.name), m.online ? 1 : 0]));
    metric('findmyminers_miner_hashrate_ths', 'Hashrate du mineur en TH/s', online.map((m) => [label(m.id, m.name), m.latest?.hashrateTHs]));
    metric('findmyminers_miner_temperature_celsius', 'Temperature des puces en degres Celsius', online.map((m) => [label(m.id, m.name), m.latest?.tempAvg]));
    metric('findmyminers_miner_power_watts', 'Consommation du mineur en watts', online.map((m) => [label(m.id, m.name), m.latest?.powerW]));
    metric('findmyminers_miner_chip_error_percent', 'Erreurs de puce en pourcentage', online.map((m) => [label(m.id, m.name), m.chips?.errorRatePct]));
    metric('findmyminers_miner_best_share', 'Meilleure part du mineur', payload.fleet.map((m) => [label(m.id, m.name), m.latest?.bestShare]));

    res.setHeader('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).send(`${lines.join('\n')}\n`);
  } catch (error) {
    return res.status(500).send(`# ${error instanceof Error ? error.message : 'mesures indisponibles'}\n`);
  }
}
