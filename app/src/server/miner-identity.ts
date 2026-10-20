/**
 * Identite des mineurs par adresse MAC.
 *
 * La configuration rattache nom, groupe et reglages a une adresse IP. Quand la
 * box redistribue ses adresses (DHCP), deux machines peuvent echanger leurs
 * IP : leurs noms se retrouvent inverses (vu le 2026-10-19, « NerdQX » affiche
 * sur un Bitaxe et l'inverse). On retient donc la MAC de chaque mineur au
 * premier poll, puis :
 *   - deux entrees dont les machines ont echange leurs IP : on echange leurs
 *     IP dans la configuration, et chaque nom suit sa machine ;
 *   - une machine inconnue a l'adresse d'un mineur, ou un echange incomplet :
 *     une ligne au journal, sans rien changer.
 * Un ecart n'est retenu qu'apres 3 polls de suite : pendant une reattribution,
 * un poll isole peut tomber sur le mauvais appareil.
 *
 * Les compteurs vivent sur globalThis : la boucle serveur et les routes d'API
 * (deux copies du module) partagent le meme etat.
 */
import { mutateDashboardConfig, type MinerNode } from '@/server/miner-config';
import type { PollResult } from '@/server/drivers/types';
import { appendMinerEvent } from '@/server/event-history';

const CONFIRM_POLLS = 3;

type Shared = typeof globalThis & {
  __fmmIdentity?: { mismatches: Map<string, number>; warned: Set<string>; busy: boolean };
};

function state() {
  const shared = globalThis as Shared;
  shared.__fmmIdentity ??= { mismatches: new Map(), warned: new Set(), busy: false };
  return shared.__fmmIdentity;
}

/** « AA-BB-… » ou « aa:bb:… » : une seule ecriture. */
export function normaliseMac(mac?: string): string {
  return (mac || '').trim().toLowerCase().replace(/-/g, ':');
}

type Sighting = { at: MinerNode; mac: string; owner?: MinerNode };

/**
 * Appele a chaque poll de la flotte (sans await), avec les resultats dans
 * l'ordre de `miners`.
 */
export async function reconcileMinerIdentity(orgId: string, miners: MinerNode[], live: Array<PollResult | null>): Promise<void> {
  const s = state();
  if (s.busy) return;
  s.busy = true;
  try {
    const byMac = new Map<string, MinerNode>();
    for (const miner of miners) if (miner.mac) byMac.set(normaliseMac(miner.mac), miner);

    const learned = new Map<string, string>();
    const confirmed: Sighting[] = [];
    miners.forEach((miner, i) => {
      const mac = normaliseMac(live[i]?.mac);
      if (!mac) return;
      const key = `${orgId}:${miner.id}`;
      if (!miner.mac) {
        // Premiere fois : on retient sa MAC, si aucune autre entree ne l'a deja.
        if (!byMac.has(mac)) learned.set(miner.id, mac);
        return;
      }
      if (normaliseMac(miner.mac) === mac) {
        s.mismatches.delete(key);
        s.warned.delete(key);
        return;
      }
      const count = (s.mismatches.get(key) ?? 0) + 1;
      s.mismatches.set(key, count);
      if (count >= CONFIRM_POLLS) confirmed.push({ at: miner, mac, owner: byMac.get(mac) });
    });

    // Echange complet : la machine de B repond a l'IP de A, et celle de A a l'IP de B.
    const swaps: Array<[MinerNode, MinerNode]> = [];
    const handled = new Set<string>();
    for (const sighting of confirmed) {
      const owner = sighting.owner;
      if (!owner || handled.has(sighting.at.id)) continue;
      const back = confirmed.find((other) => other.at.id === owner.id && other.owner?.id === sighting.at.id);
      if (!back) continue;
      swaps.push([sighting.at, owner]);
      handled.add(sighting.at.id);
      handled.add(owner.id);
    }

    if (learned.size || swaps.length) {
      const done: Array<[MinerNode, MinerNode]> = [];
      await mutateDashboardConfig(orgId, (config) => {
        for (const entry of config.miners) {
          const mac = learned.get(entry.id);
          if (mac && !entry.mac) entry.mac = mac;
        }
        for (const [a, b] of swaps) {
          const ea = config.miners.find((m) => m.id === a.id);
          const eb = config.miners.find((m) => m.id === b.id);
          // Relu sous verrou : un autre poll a pu deja faire l'echange.
          if (!ea || !eb || ea.ip !== a.ip || eb.ip !== b.ip) continue;
          [ea.ip, eb.ip] = [eb.ip, ea.ip];
          [ea.port, eb.port] = [eb.port, ea.port];
          done.push([a, b]);
        }
      });
      for (const [a, b] of done) {
        s.mismatches.delete(`${orgId}:${a.id}`);
        s.mismatches.delete(`${orgId}:${b.id}`);
        const message = `${a.name} and ${b.name} swapped IP addresses (router DHCP): recognised by their MAC address, each name now follows its machine (${a.name} → ${b.ip}, ${b.name} → ${a.ip}).`;
        for (const miner of [a, b]) {
          await appendMinerEvent({
            ts: Date.now(),
            type: 'identity-swap',
            category: 'system',
            severity: 'info',
            minerId: miner.id,
            minerName: miner.name,
            message,
          }, orgId).catch(() => {});
        }
      }
    }

    // Machine inconnue, ou echange incomplet : signale une fois, sans rien changer.
    for (const sighting of confirmed) {
      if (handled.has(sighting.at.id)) continue;
      const key = `${orgId}:${sighting.at.id}`;
      if (s.warned.has(key)) continue;
      s.warned.add(key);
      await appendMinerEvent({
        ts: Date.now(),
        type: 'identity-mismatch',
        category: 'alert',
        severity: 'warning',
        minerId: sighting.at.id,
        minerName: sighting.at.name,
        message: sighting.owner
          ? `${sighting.owner.name}'s machine now answers at ${sighting.at.name}'s address (${sighting.at.ip}). Check the router's DHCP leases.`
          : `Another machine answers at ${sighting.at.name}'s address (${sighting.at.ip}). Its name may no longer match: check the router's DHCP leases.`,
      }, orgId).catch(() => {});
    }
  } finally {
    s.busy = false;
  }
}
