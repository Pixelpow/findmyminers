/**
 * POST /api/agent/pair  { code, name }
 * Appelée par l'appli de la maison : échange le code d'appairage affiché sur
 * le serveur central contre un jeton. Sans compte ni session : le code, à
 * usage unique et valable 15 minutes, est la seule preuve. D'où la limite de
 * tentatives par adresse.
 * → { agentId, token, orgName }
 */
import type { NextApiRequest, NextApiResponse } from 'next';
import { redeemPairingCode } from '@/server/agent-link';
import { isRateLimited } from '@/server/rate-limit';

export default function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  if (process.env.LOCAL_MODE === '1') return res.status(404).json({ error: 'Ce serveur n’accepte pas d’appairage.' });
  if (isRateLimited(req, { maxAttempts: 10, windowMs: 10 * 60_000 })) {
    return res.status(429).json({ error: 'Trop de tentatives. Réessaie dans dix minutes.' });
  }
  const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
  const code = typeof body.code === 'string' ? body.code : '';
  const name = typeof body.name === 'string' ? body.name : '';
  const result = code ? redeemPairingCode(code, name) : null;
  if (!result) return res.status(400).json({ error: 'Code invalide ou expiré. Génère-en un nouveau sur le serveur.' });
  return res.status(200).json({ agentId: result.agent.id, token: result.token, orgName: name || 'FindMyMiners' });
}
