import type { NextApiRequest, NextApiResponse } from 'next';

export default function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  // Age du dernier cycle de la boucle serveur (alertes et automatismes) :
  // un serveur qui repond mais ne mesure plus rien n'est pas « ok ».
  const lastCycle = (globalThis as { __findMyMinersLastCycle?: number }).__findMyMinersLastCycle;
  const loopAgeSeconds = lastCycle ? Math.round((Date.now() - lastCycle) / 1000) : null;
  return res.status(200).json({
    status: loopAgeSeconds !== null && loopAgeSeconds > 300 ? 'stalled' : 'ok',
    service: 'findmyminers',
    ts: Date.now(),
    loopAgeSeconds,
  });
}
