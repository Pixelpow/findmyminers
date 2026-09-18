/**
 * GET /api/miner/arp-sweep — diagnostic local.
 *
 * Trouve les machines qui n'ouvrent aucun port. Un mineur comme le NerdNOS ne
 * fait qu'une connexion stratum sortante : il ne repond a aucun scan, mais il
 * possede bien une adresse sur le reseau.
 *
 * On envoie donc un datagramme UDP a chaque adresse du sous-reseau. Peu importe
 * que personne n'ecoute : pour emettre, le systeme doit d'abord resoudre
 * l'adresse materielle, et l'hote vivant repond a cette resolution. La table
 * ARP se remplit ainsi de tout ce qui est present, silencieux compris.
 *
 * Reserve au mode local.
 */
import type { NextApiRequest, NextApiResponse } from 'next';
import { createSocket } from 'node:dgram';
import { networkInterfaces } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { getDefaultSubnet } from '@/server/discovery/prescan';

const run = promisify(execFile);

/** Reveille chaque adresse du sous-reseau, sans rien attendre en retour. */
async function udpSweep(subnet: string): Promise<void> {
  const socket = createSocket('udp4');
  await new Promise<void>((resolve) => socket.bind(resolve));
  socket.on('error', () => {});
  const payload = Buffer.from([0]);
  for (let host = 1; host <= 254; host++) {
    // Port 9 (discard) : aucun service n'y repond, ce n'est pas le but.
    socket.send(payload, 9, `${subnet}.${host}`, () => {});
  }
  await new Promise((resolve) => setTimeout(resolve, 2500));
  socket.close();
}

/** Table ARP du systeme, restreinte au sous-reseau. */
async function arpTable(subnet: string): Promise<{ ip: string; mac: string }[]> {
  const { stdout } = await run('arp', ['-a'], { windowsHide: true, timeout: 10_000 });
  const found: { ip: string; mac: string }[] = [];
  for (const line of stdout.split(/\r?\n/)) {
    const match = /(\d+\.\d+\.\d+\.\d+)\s+([0-9a-fA-F]{2}([-:])[0-9a-fA-F]{2}(\3[0-9a-fA-F]{2}){4})/.exec(line);
    if (!match || !match[1].startsWith(`${subnet}.`)) continue;
    found.push({ ip: match[1], mac: match[2].toUpperCase().replace(/-/g, ':') });
  }
  return found;
}

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (process.env.LOCAL_MODE !== '1') {
    return res.status(403).json({ error: 'Diagnostic reserve au mode local' });
  }
  const subnet = typeof req.query.subnet === 'string' ? req.query.subnet : getDefaultSubnet();
  try {
    await udpSweep(subnet);
    const arp = await arpTable(subnet);
    // Adresses du serveur lui-meme : c'est celle-ci qu'on tape depuis un
    // telephone, « localhost » designant toujours l'appareil qui l'ecrit.
    const self: string[] = [];
    for (const list of Object.values(networkInterfaces())) {
      for (const entry of list || []) {
        if (entry.family === 'IPv4' && !entry.internal) self.push(entry.address);
      }
    }
    res.status(200).json({ subnet, self, count: arp.length, arp });
  } catch (error) {
    res.status(500).json({ error: (error as Error).message });
  }
}
