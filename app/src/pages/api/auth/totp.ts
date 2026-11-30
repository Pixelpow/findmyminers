/**
 * /api/auth/totp : la double authentification du compte connecté.
 *   GET                                    → { enabled }
 *   POST { action: 'setup' }               → { secret, uri }   secret à recopier dans l'appli d'authentification
 *   POST { action: 'enable', code }        → { enabled: true, backupCodes } après un premier code correct
 *   POST { action: 'backup', code }        → { backupCodes }   remplace les codes de secours
 *   POST { action: 'disable', password, code } → { enabled: false }
 * Sans objet en mode local, où il n'y a pas de compte.
 */
import type { NextApiRequest, NextApiResponse } from 'next';
import { beginTotpSetup, disableTotp, enableTotp, regenerateBackupCodes, totpStatus } from '@/server/saas-auth';
import { isRateLimited } from '@/server/rate-limit';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (process.env.LOCAL_MODE === '1' || process.env.DEMO_MODE === '1') {
    return res.status(404).json({ error: 'Pas de compte sur cette installation.' });
  }
  try {
    if (req.method === 'GET') {
      const status = await totpStatus(req);
      return status ? res.status(200).json(status) : res.status(401).json({ error: 'Authentication required' });
    }
    if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
    // Six chiffres se devinent vite sans limite : dix essais par minute.
    if (isRateLimited(req, { maxAttempts: 10, windowMs: 60_000 })) {
      return res.status(429).json({ error: 'Trop d’essais. Réessaie dans une minute.' });
    }
    const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const text = (value: unknown) => (typeof value === 'string' ? value : '');
    switch (body.action) {
      case 'setup':
        return res.status(200).json(await beginTotpSetup(req));
      case 'enable':
        // Les codes de secours ne sont rendus que cette fois.
        return res.status(200).json({ enabled: true, backupCodes: await enableTotp(req, text(body.code)) });
      case 'backup':
        return res.status(200).json({ enabled: true, backupCodes: await regenerateBackupCodes(req, text(body.code)) });
      case 'disable':
        await disableTotp(req, text(body.password), text(body.code));
        return res.status(200).json({ enabled: false });
      default:
        return res.status(400).json({ error: 'Action inconnue.' });
    }
  } catch (error) {
    return res.status(400).json({ error: error instanceof Error ? error.message : 'Opération impossible.' });
  }
}
