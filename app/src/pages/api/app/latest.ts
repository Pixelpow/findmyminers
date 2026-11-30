/**
 * /api/app/latest : la dernière version publiée, sur le serveur central.
 *   GET   (public, sans compte)  → { version, notes, url, publishedAt } ou 404
 *         Les applis de la maison la lisent pour savoir si elles sont à jour.
 *   POST  { version, notes, url } (compte listé dans ADMIN_EMAILS)
 *         Publie une version : toutes les applis reliées l'afficheront.
 */
import type { NextApiRequest, NextApiResponse } from 'next';
import { getAuthContext } from '@/server/saas-auth';
import { canPublish, forgetUpdateCache, publishRelease, readPublishedRelease } from '@/server/update-check';

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (process.env.LOCAL_MODE === '1' || process.env.DEMO_MODE === '1') {
    return res.status(404).json({ error: 'Ce serveur ne publie pas de version.' });
  }
  if (req.method === 'GET') {
    const release = readPublishedRelease();
    res.setHeader('Cache-Control', 'public, max-age=300');
    return release ? res.status(200).json(release) : res.status(404).json({ error: 'Aucune version publiée.' });
  }
  if (req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });

  const auth = await getAuthContext(req);
  if (!auth) return res.status(401).json({ error: 'Authentication required' });
  if (!canPublish(auth.user.email)) return res.status(403).json({ error: 'Seul un administrateur du serveur peut publier une version.' });
  try {
    const release = publishRelease(req.body);
    forgetUpdateCache();
    return res.status(200).json(release);
  } catch (error) {
    return res.status(400).json({ error: error instanceof Error ? error.message : 'Publication impossible.' });
  }
}
