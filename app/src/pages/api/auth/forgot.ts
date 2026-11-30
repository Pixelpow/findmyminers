/**
 * POST /api/auth/forgot  { email }
 * Mot de passe oublié : envoie un lien de réinitialisation, valable 30
 * minutes et utilisable une fois. La réponse est la même que l'adresse ait un
 * compte ou non : elle ne dit pas qui est inscrit.
 *
 * Le lien est bâti sur PUBLIC_URL (l'adresse publique du serveur), jamais sur
 * l'en-tête Host de la requête : sinon, quiconque pourrait faire envoyer à
 * une victime un lien pointant vers son propre site.
 */
import type { NextApiRequest, NextApiResponse } from 'next';
import { requestPasswordReset } from '@/server/saas-auth';
import { sendMail } from '@/server/mailer';
import { isRateLimited } from '@/server/rate-limit';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  if (process.env.LOCAL_MODE === '1' || process.env.DEMO_MODE === '1') {
    return res.status(404).json({ error: 'Pas de compte sur cette installation.' });
  }
  if (isRateLimited(req, { maxAttempts: 3, windowMs: 10 * 60_000 })) {
    return res.status(429).json({ error: 'Trop de demandes. Réessaie dans dix minutes.' });
  }
  const body = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
  const email = typeof body.email === 'string' ? body.email : '';
  try {
    const reset = await requestPasswordReset(email);
    if (reset) {
      const base = (process.env.PUBLIC_URL || '').replace(/\/+$/, '');
      const link = `${base || '[adresse du serveur]'}/reset?token=${reset.token}`;
      await sendMail({
        to: reset.email,
        subject: 'FindMyMiners : choisir un nouveau mot de passe',
        text: [
          'Bonjour,',
          '',
          'Une réinitialisation du mot de passe de ton compte FindMyMiners a été demandée.',
          'Pour en choisir un nouveau, ouvre ce lien dans les 30 minutes :',
          '',
          link,
          '',
          'Si tu n’es pas à l’origine de cette demande, ignore ce message : ton mot de passe ne change pas.',
        ].join('\n'),
      });
    }
  } catch (error) {
    console.warn(`[mot de passe oublié] ${(error as Error).message}`);
  }
  return res.status(200).json({ ok: true });
}
