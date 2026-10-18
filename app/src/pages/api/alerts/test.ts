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

  // Meme chemin et meme format que les vraies alertes, dans la langue choisie.
  const farm = auth.organization.name || 'FindMyMiners';
  const message = body.language === 'fr'
    ? `✅ FindMyMiners — ${farm} : les notifications fonctionnent. Les alertes arriveront sous cette forme : « 🌡️ Bitaxe chauffe : 78.0 °C (max 81.0 °C). »`
    : `✅ FindMyMiners — ${farm}: notifications are working. Alerts will look like this: "🌡️ Bitaxe is overheating: 78.0 °C (max 81.0 °C)."`;
  const result = await testAlertChannels(channels, message);
  return res.status(200).json(result);
}
