/**
 * /api/cloud/link : l'accès à distance, vu des Paramètres.
 *
 * Sur l'appli de la maison (LOCAL_MODE) :
 *   GET    → état de la liaison (jamais le jeton)
 *   POST   { url, code, name }      relie l'appli à un compte
 *   PATCH  { remoteControl }        autorise ou non le pilotage à distance
 *   DELETE                          coupe la liaison
 *
 * Sur le serveur central :
 *   GET    → { mode: 'server', agents }   applis reliées à ce compte
 *   POST   → { code, expiresAt }          nouveau code d'appairage
 *   DELETE { agentId }                    révoque une appli
 */
import type { NextApiRequest, NextApiResponse } from 'next';
import { requireAuth } from '@/server/saas-auth';
import { cloudLinkStatus, linkToCloud, setRemoteControl, unlinkFromCloud } from '@/server/cloud-link';
import { createPairingCode, listAgents, removeAgent } from '@/server/agent-link';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const auth = await requireAuth(req, res);
  if (!auth) return;
  const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;

  try {
    if (process.env.LOCAL_MODE !== '1') {
      const orgId = auth.organization.id;
      if (req.method === 'GET') return res.status(200).json({ mode: 'server', agents: listAgents(orgId) });
      if (req.method === 'POST') return res.status(200).json({ mode: 'server', ...createPairingCode(orgId) });
      if (req.method === 'DELETE') {
        const agentId = typeof body.agentId === 'string' ? body.agentId : '';
        return removeAgent(orgId, agentId)
          ? res.status(200).json({ mode: 'server', agents: listAgents(orgId) })
          : res.status(404).json({ error: 'Appli introuvable.' });
      }
      return res.status(405).json({ error: 'Method not allowed' });
    }

    if (req.method === 'GET') return res.status(200).json({ mode: 'home', ...cloudLinkStatus() });
    if (req.method === 'POST') {
      const url = typeof body.url === 'string' ? body.url : '';
      const code = typeof body.code === 'string' ? body.code : '';
      const name = typeof body.name === 'string' ? body.name : '';
      if (!url || !code) return res.status(400).json({ error: 'Adresse du serveur et code requis.' });
      return res.status(200).json({ mode: 'home', ...(await linkToCloud(url, code, name)) });
    }
    if (req.method === 'PATCH') {
      return res.status(200).json({ mode: 'home', ...setRemoteControl(body.remoteControl === true) });
    }
    if (req.method === 'DELETE') {
      unlinkFromCloud();
      return res.status(200).json({ mode: 'home', ...cloudLinkStatus() });
    }
    return res.status(405).json({ error: 'Method not allowed' });
  } catch (error) {
    return res.status(400).json({ error: error instanceof Error ? error.message : 'Opération impossible.' });
  }
}
