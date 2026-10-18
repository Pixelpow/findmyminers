/**
 * GET  /api/miner/backup — rend toute la configuration dans un fichier.
 * POST /api/miner/backup — la restaure.
 *
 * La zone dangereuse des reglages propose de tout reinitialiser, sans rien
 * pour sauvegarder d'abord. Une flotte, ses pools, ses tarifs et ses creneaux
 * se reconstruisent en une heure ; un fichier l'evite.
 *
 * L'etat de veille des machines n'est volontairement pas exporte : il decrit
 * ce que fait la flotte en ce moment, pas comment elle est configuree, et le
 * restaurer remettrait en veille des mineurs qui tournent.
 */
import type { NextApiRequest, NextApiResponse } from 'next';
import { readDashboardConfig, sanitizeMiners, updateDashboardConfig } from '@/server/miner-config';
import { requireAuth } from '@/server/saas-auth';

const FORMAT = 'findmyminers-config';
const VERSION = 1;

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const auth = await requireAuth(req, res);
  if (!auth) return;
  const orgId = auth.organization.id;

  if (req.method === 'GET') {
    const config = await readDashboardConfig(orgId);
    const { minerPower, ...rest } = config;
    const payload = {
      format: FORMAT,
      version: VERSION,
      exportedAt: new Date().toISOString(),
      config: {
        ...rest,
        // Les creneaux et le reglage Tempo se gardent ; pas les etats courants.
        minerPower: minerPower
          ? { schedule: minerPower.schedule, tempo: minerPower.tempo }
          : undefined,
      },
    };
    const stamp = new Date().toISOString().slice(0, 10);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="findmyminers-${stamp}.json"`);
    return res.status(200).send(JSON.stringify(payload, null, 2));
  }

  if (req.method === 'POST') {
    const body = req.body || {};
    if (body.format !== FORMAT) {
      return res.status(400).json({ error: 'Ce fichier n’est pas une sauvegarde FindMyMiners.' });
    }
    if (Number(body.version) > VERSION) {
      return res.status(400).json({ error: 'Sauvegarde créée par une version plus récente de l’application.' });
    }
    const config = body.config;
    if (!config || typeof config !== 'object' || !Array.isArray(config.miners)) {
      return res.status(400).json({ error: 'Sauvegarde illisible : aucun mineur dedans.' });
    }
    const miners = sanitizeMiners(config.miners);
    if (config.miners.length > 0 && miners.length === 0) {
      return res.status(400).json({ error: 'Sauvegarde illisible : aucun mineur valide dedans.' });
    }
    // L'etat courant de veille ne se restaure jamais (voir plus haut).
    const { minerPower, ...rest } = config;
    const merged = await updateDashboardConfig({
      ...rest,
      miners,
      ...(minerPower && typeof minerPower === 'object'
        ? { minerPower: { schedule: minerPower.schedule, tempo: minerPower.tempo } }
        : {}),
    }, orgId);
    return res.status(200).json({ ok: true, miners: merged.miners.length });
  }

  res.setHeader('Allow', 'GET, POST');
  return res.status(405).json({ error: 'Method not allowed' });
}
