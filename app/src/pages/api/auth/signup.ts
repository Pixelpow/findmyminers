import type { NextApiRequest, NextApiResponse } from 'next';
import { signupAndCreateSession } from '@/server/saas-auth';
import { isRateLimited } from '@/server/rate-limit';
import { sendVerificationMail } from '@/server/mailer';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  // En mode local il n'y a ni comptes ni organisations : en creer un ferait
  // basculer toute l'appli sur une organisation vide, la flotte disparaitrait.
  if (process.env.LOCAL_MODE === '1') {
    return res.status(404).json({ error: 'Comptes désactivés en mode local.' });
  }

  if (isRateLimited(req, { maxAttempts: 3, windowMs: 60_000 })) {
    return res.status(429).json({ error: 'Too many signup attempts. Please try again later.' });
  }

  try {
    const body = req.body || {};
    const { emailVerifyToken, ...payload } = await signupAndCreateSession(
      {
        name: typeof body.name === 'string' ? body.name : '',
        email: typeof body.email === 'string' ? body.email : '',
        password: typeof body.password === 'string' ? body.password : '',
        organizationName: typeof body.organizationName === 'string' ? body.organizationName : undefined,
      },
      res,
    );
    // Le lien de confirmation part par e-mail ; un envoi qui échoue ne bloque pas l'inscription.
    void sendVerificationMail(payload.user.email, emailVerifyToken).catch(() => {});
    return res.status(200).json(payload);
  } catch (error: any) {
    return res.status(400).json({ error: error.message || 'Signup failed' });
  }
}
