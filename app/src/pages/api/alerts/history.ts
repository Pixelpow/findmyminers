import type { NextApiRequest, NextApiResponse } from 'next';
import { requireAuth } from '@/server/saas-auth';
import { clearAlertHistory, deleteAlertEvents, readAlertHistory, type AlertEventRef } from '@/server/alert-history';

/**
 * GET /api/alerts/history
 * Returns the alert history for the authenticated org.
 * Optional query params: limit (default 200), type (filter by alert type)
 *
 * DELETE /api/alerts/history  { events: [{ ts, type, minerId }] } | { all: true }
 *   → { deleted } : efface ces envois du journal, ou tout le journal.
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'GET' && req.method !== 'DELETE') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  // Demo mode: mock alert data ; ce qu'on y efface ne l'est qu'en memoire.
  if (process.env.DEMO_MODE === '1') {
    const { deleteDemoAlerts, demoAlerts } = await import('@/server/demo-data');
    if (req.method === 'GET') return res.status(200).json(demoAlerts());
    const target = deletionTarget(req.body);
    if (!target) return res.status(400).json(BAD_DELETE);
    return res.status(200).json({ deleted: deleteDemoAlerts(target) });
  }

  const auth = await requireAuth(req, res);
  if (!auth) return;

  const orgId = auth.organization.id;

  if (req.method === 'DELETE') {
    const target = deletionTarget(req.body);
    if (!target) return res.status(400).json(BAD_DELETE);
    try {
      const deleted = target === 'all' ? await clearAlertHistory(orgId) : await deleteAlertEvents(orgId, target);
      return res.status(200).json({ deleted });
    } catch (error) {
      return res.status(500).json({ error: error instanceof Error ? error.message : 'Effacement impossible' });
    }
  }

  const limit = Math.min(1000, Math.max(1, Number(req.query.limit) || 200));
  const typeFilter = typeof req.query.type === 'string' ? req.query.type : undefined;

  try {
    let events = await readAlertHistory(orgId);

    if (typeFilter) {
      events = events.filter((e) => e.type === typeFilter);
    }

    // Return most recent first
    const recent = events.slice(-limit).reverse();

    return res.status(200).json({ events: recent, total: events.length });
  } catch (error: any) {
    return res.status(500).json({ error: error.message || 'Failed to read alert history' });
  }
}

const BAD_DELETE = { error: 'events ([{ ts, type, minerId }]) ou all requis.', errorEn: 'events ([{ ts, type, minerId }]) or all required.' };

/** Ce qu'il faut effacer : tout le journal, ou ces envois (5 000 au plus, sa taille). */
function deletionTarget(raw: unknown): 'all' | AlertEventRef[] | null {
  const body = (raw && typeof raw === 'object' ? raw : {}) as { all?: unknown; events?: unknown };
  if (body.all === true) return 'all';
  if (!Array.isArray(body.events) || !body.events.length || body.events.length > 5000) return null;
  const refs: AlertEventRef[] = [];
  for (const item of body.events) {
    const ref = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
    if (typeof ref.ts !== 'number' || !Number.isFinite(ref.ts) || typeof ref.type !== 'string' || typeof ref.minerId !== 'string') return null;
    refs.push({ ts: ref.ts, type: ref.type, minerId: ref.minerId });
  }
  return refs;
}
