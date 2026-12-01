/**
 * POST /api/auth/verify  { token }          confirme l'adresse e-mail du compte
 * POST /api/auth/verify  { resend: true }   renvoie le lien (session requise)
 *
 * À l'inscription, un lien est envoyé à l'adresse donnée : tant qu'il n'a pas
 * été ouvert, rien ne prouve que le compte appartient bien à cette adresse,
 * et un « mot de passe oublié » partirait chez quelqu'un d'autre. Le lien
 * vaut 48 heures et ne sert qu'une fois.
 *
 * Comme pour le mot de passe oublié, le lien est bâti sur PUBLIC_URL, jamais
 * sur l'en-tête Host de la requête.
 */
import type { NextApiRequest, NextApiResponse } from 'next';
import { createEmailVerification, getAuthContext, verifyEmail } from '@/server/saas-auth';
import { sendVerificationMail } from '@/server/mailer';
import { isRateLimited } from '@/server/rate-limit';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  if (process.env.LOCAL_MODE === '1' || process.env.DEMO_MODE === '1') {
    return res.status(404).json({ error: 'Pas de compte sur cette installation.' });
  }
  const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;

  if (body.resend === true) {
    if (isRateLimited(req, { maxAttempts: 3, windowMs: 10 * 60_000, scope: 'resend' })) {
      return res.status(429).json({ error: 'Trop de demandes. Réessaie dans dix minutes.' });
    }
    const auth = await getAuthContext(req);
    if (!auth) return res.status(401).json({ error: 'Not authenticated' });
    try {
      const pending = await createEmailVerification(auth.user.id);
      // Déjà confirmée : rien à renvoyer.
      if (!pending) return res.status(200).json({ ok: true, alreadyVerified: true });
      const sent = await sendVerificationMail(pending.email, pending.token);
      return res.status(200).json({ ok: true, sent });
    } catch (error) {
      return res.status(500).json({ error: error instanceof Error ? error.message : 'Envoi impossible.' });
    }
  }

  if (isRateLimited(req, { maxAttempts: 10, windowMs: 10 * 60_000 })) {
    return res.status(429).json({ error: 'Trop d’essais. Réessaie dans dix minutes.' });
  }
  try {
    await verifyEmail(typeof body.token === 'string' ? body.token : '');
    return res.status(200).json({ ok: true });
  } catch (error) {
    return res.status(400).json({ error: error instanceof Error ? error.message : 'Confirmation impossible.' });
  }
}
