/**
 * GET /api/miner/port-sweep?ip=…&to=… — diagnostic local.
 *
 * Balaye les ports d'une seule machine. Sert a savoir si un firmware inconnu
 * expose quoi que ce soit avant de decider s'il peut etre pilote, ou seulement
 * observe depuis le pool.
 *
 * Reserve au mode local.
 */
import type { NextApiRequest, NextApiResponse } from 'next';
import { connect } from 'node:net';

function portOpen(ip: string, port: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host: ip, port });
    const done = (open: boolean) => {
      socket.destroy();
      resolve(open);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (process.env.LOCAL_MODE !== '1') {
    return res.status(403).json({ error: 'Diagnostic reserve au mode local' });
  }
  const ip = typeof req.query.ip === 'string' ? req.query.ip : '';
  if (!/^\d+\.\d+\.\d+\.\d+$/.test(ip)) return res.status(400).json({ error: 'ip requise' });

  const from = Number(req.query.from) || 1;
  const to = Math.min(Number(req.query.to) || 10_000, 65_535);
  const timeoutMs = Number(req.query.timeoutMs) || 900;
  // Un ESP32 ne tient pas des centaines de connexions simultanees : il les
  // jette, et le balayage conclut a tort qu'aucun port n'est ouvert. D'ou un
  // parallelisme reglable, et volontairement bas par defaut.
  const concurrency = Math.max(1, Math.min(400, Number(req.query.concurrency) || 8));

  const open: number[] = [];
  let cursor = from;
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (cursor <= to) {
        const port = cursor++;
        if (await portOpen(ip, port, timeoutMs)) open.push(port);
      }
    }),
  );

  res.status(200).json({ ip, from, to, open: open.sort((a, b) => a - b) });
}
