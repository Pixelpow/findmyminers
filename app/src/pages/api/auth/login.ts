import type { NextApiRequest, NextApiResponse } from 'next';
import { LoginError, loginAndCreateSession } from '@/server/saas-auth';
import { isRateLimited } from '@/server/rate-limit';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  // En mode local, une session ouverte ici prendrait le pas sur l'organisation
  // locale (voir getAuthContext).
  if (process.env.LOCAL_MODE === '1') {
    return res.status(404).json({ error: 'Comptes désactivés en mode local.' });
  }

  if (isRateLimited(req, { maxAttempts: 5, windowMs: 60_000 })) {
    return res.status(429).json({ error: 'Too many login attempts. Please try again later.' });
  }

  try {
    const body = req.body || {};
    const payload = await loginAndCreateSession(
      {
        email: typeof body.email === 'string' ? body.email : '',
        password: typeof body.password === 'string' ? body.password : '',
        totp: typeof body.totp === 'string' ? body.totp : undefined,
      },
      res,
    );
    return res.status(200).json(payload);
  } catch (error: any) {
    // `code` dit a l'interface s'il faut demander le code du second facteur.
    return res.status(401).json({ error: error.message || 'Login failed', code: error instanceof LoginError ? error.code : 'invalid' });
  }
}
