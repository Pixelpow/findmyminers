/**
 * POST /api/auth/reset  { token, password }
 * Choisit un nouveau mot de passe avec le lien reçu par e-mail. Toutes les
 * sessions du compte sont fermées. La double authentification, elle, reste en
 * place : le nouveau mot de passe ne suffit pas à se connecter.
 */
import type { NextApiRequest, NextApiResponse } from 'next';
import { resetPassword } from '@/server/saas-auth';
import { isRateLimited } from '@/server/rate-limit';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  if (process.env.LOCAL_MODE === '1' || process.env.DEMO_MODE === '1') {
    return res.status(404).json({ error: 'Pas de compte sur cette installation.' });
  }
  if (isRateLimited(req, { maxAttempts: 10, windowMs: 10 * 60_000 })) {
    return res.status(429).json({ error: 'Trop d’essais. Réessaie dans dix minutes.' });
  }
  const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
  try {
    await resetPassword(typeof body.token === 'string' ? body.token : '', typeof body.password === 'string' ? body.password : '');
    return res.status(200).json({ ok: true });
  } catch (error) {
    return res.status(400).json({ error: error instanceof Error ? error.message : 'Réinitialisation impossible.' });
  }
}
