/**
 * GET /api/miner/probe-unknown — diagnostic local.
 *
 * Balaye le sous-reseau et rend TOUS les hotes qui ouvrent un port, y compris
 * ceux qu'aucun driver ne reconnait, avec le debut de leur reponse HTTP. Sert a
 * identifier un firmware inconnu avant de lui ecrire un driver.
 *
 * Reserve au mode local : rien de tout cela n'a de sens, ni de legitimite, sur
 * une instance partagee.
 */
import type { NextApiRequest, NextApiResponse } from 'next';
import { findOpenHosts, getDefaultSubnet } from '@/server/discovery/prescan';

const PORTS = [80, 4028, 8080, 443];

async function peek(ip: string, port: number): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 2500);
  try {
    const response = await fetch(`http://${ip}:${port}/`, { signal: controller.signal });
    const text = await response.text();
    const title = /<title[^>]*>([^<]*)<\/title>/i.exec(text)?.[1];
    return `${response.status} ${title ? `title=${title} ` : ''}${text.slice(0, 200).replace(/\s+/g, ' ')}`;
  } catch (error) {
    return `injoignable en HTTP (${(error as Error).name})`;
  } finally {
    clearTimeout(timer);
  }
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (process.env.LOCAL_MODE !== '1') {
    return res.status(403).json({ error: 'Diagnostic reserve au mode local' });
  }

  const subnet = typeof req.query.subnet === 'string' ? req.query.subnet : getDefaultSubnet();
  const open = await findOpenHosts({
    subnet,
    from: 2,
    to: 254,
    ports: PORTS,
    timeoutMs: 500,
    concurrency: 200,
  });

  const hosts = await Promise.all(
    [...open.entries()].map(async ([ip, ports]) => ({
      ip,
      ports: [...ports],
      http: ports.has(80) ? await peek(ip, 80) : null,
    })),
  );

  res.status(200).json({ subnet, count: hosts.length, hosts: hosts.sort((a, b) => a.ip.localeCompare(b.ip, undefined, { numeric: true })) });
}
