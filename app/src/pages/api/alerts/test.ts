import type { NextApiRequest, NextApiResponse } from 'next';
import { requireAuth } from '@/server/saas-auth';
import { testAlertChannels } from '@/server/alerts';

/**
 * POST /api/alerts/test
 * Envoie un message de test sur les canaux fournis, sans rien enregistrer :
 * on peut vérifier un webhook ou un bot Telegram avant de le sauvegarder.
 * Body : { webhookUrl?, telegramBotToken?, telegramChatId? }
 */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const auth = await requireAuth(req, res);
  if (!auth) return;

  const body = (req.body || {}) as Record<string, unknown>;
  const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : undefined);
  const channels = {
    webhookUrl: text(body.webhookUrl),
    telegramBotToken: text(body.telegramBotToken),
    telegramChatId: text(body.telegramChatId),
  };

  if (!channels.webhookUrl && !(channels.telegramBotToken && channels.telegramChatId)) {
    return res.status(400).json({ error: 'No channel to test' });
  }

  const result = await testAlertChannels(
    channels,
    `✅ FindMyMiners — ${auth.organization.name || 'test'}: notifications are working.`,
  );
  return res.status(200).json(result);
}
