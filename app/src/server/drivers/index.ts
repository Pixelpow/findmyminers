/**
 * Driver registry — the single entry point for talking to any miner.
 *
 * Discovery, fleet polling, the control endpoints and the agent all go through
 * here, so adding a new miner family is just: write a driver, append it to
 * `DRIVERS`. Nothing else changes.
 *
 * Order matters for detection: the two HTTP drivers (AxeOS, ThorOS) probe
 * different paths on port 80 and never collide. The specific TCP drivers
 * (Antminer, Whatsminer) come before the generic cgminer driver, which is the
 * catch-all for any remaining cgminer-API device (Avalon, etc.).
 */
import type { MinerNode } from '@/server/miner-config';
import { axeosDriver } from './axeos-driver';
import { thorosDriver } from './thoros-driver';
import { antminerDriver } from './antminer-driver';
import { whatsminerDriver } from './whatsminer-driver';
import { cgminerDriver } from './cgminer-driver';
import type { DriverActionName, MinerCapability, MinerDriver, MinerIdentity, MinerProtocol, PollResult } from './types';

export * from './types';
export { normaliseName } from './device-names';

export const DRIVERS: MinerDriver[] = [
  axeosDriver,      // HTTP, port 80
  thorosDriver,     // HTTP, port 80, API /v2 (ThorOS : Hammer THOR X1 et suivants)
  antminerDriver,   // TCP 4028, GH/s, specific
  whatsminerDriver, // TCP 4028, MH/s, specific
  cgminerDriver,    // TCP 4028, generic catch-all (Avalon + others)
];

/** All distinct ports any driver wants to probe (used by discovery). */
export const ALL_DRIVER_PORTS: number[] = Array.from(
  new Set(DRIVERS.flatMap((d) => d.ports)),
);

export function getDriver(protocol: MinerProtocol): MinerDriver | undefined {
  return DRIVERS.find((d) => d.protocol === protocol);
}

/**
 * Resolve the driver for a configured miner. Uses its stored `protocol`,
 * falling back to the generic cgminer driver for legacy configs.
 */
export function getDriverForMiner(miner: Pick<MinerNode, 'protocol'>): MinerDriver {
  if (miner.protocol) {
    const d = getDriver(miner.protocol);
    if (d) return d;
  }
  return cgminerDriver;
}

export function capabilitiesForProtocol(protocol?: MinerProtocol): MinerCapability[] {
  if (!protocol) return cgminerDriver.capabilities;
  return getDriver(protocol)?.capabilities ?? [];
}

export function isActionSupported(miner: Pick<MinerNode, 'protocol'>, action: DriverActionName): boolean {
  return getDriverForMiner(miner).capabilities.includes(action);
}

/**
 * Try to identify what kind of miner lives at `ip`.
 * Probes every driver on its declared ports; first match wins.
 * Returns the matched driver protocol + identity, or null.
 */
const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Pause entre deux sondes sur le MÊME port.
 *
 * Certains firmwares embarqués ne servent qu'une connexion HTTP à la fois — le
 * THOR X1 (Hammer) en fait partie. Deux drivers qui se partagent le port 80
 * (AxeOS puis Hammer) s'y sondent coup sur coup : le second se voit refuser la
 * connexion et l'appareil passe pour absent. Mesuré sur un THOR X1 : échec
 * systématique sans pause, détection fiable à partir de 300 ms.
 */
const SAME_PORT_COOLDOWN_MS = 300;

export async function identifyMiner(
  ip: string,
  timeoutMs = 700,
  openPorts?: Set<number>,
): Promise<(MinerIdentity & { label: string }) | null> {
  let previousPort: number | null = null;
  for (const driver of DRIVERS) {
    for (const port of driver.ports) {
      // If we already know which ports are open, skip the rest.
      if (openPorts && !openPorts.has(port)) continue;
      if (previousPort === port) await delay(SAME_PORT_COOLDOWN_MS);
      previousPort = port;
      const identity = await driver.detect(ip, port, timeoutMs);
      if (identity) return { ...identity, label: driver.label };
    }
  }
  return null;
}

/**
 * Poll a configured miner using its known protocol. For legacy configs without
 * a protocol, falls back to trying cgminer then AxeOS (mirrors the old behaviour).
 */
export async function pollMiner(miner: Pick<MinerNode, 'ip' | 'port' | 'protocol'>): Promise<PollResult | null> {
  if (miner.protocol) {
    return getDriverForMiner(miner).poll(miner.ip, miner.port);
  }
  // Legacy fallback: CGMiner TCP first, then AxeOS HTTP.
  const cg = await cgminerDriver.poll(miner.ip, miner.port);
  if (cg) return cg;
  return axeosDriver.poll(miner.ip, 80);
}

/** Execute a control action on a configured miner via its driver. */
export async function controlMiner(
  miner: Pick<MinerNode, 'ip' | 'port' | 'protocol'>,
  action: DriverActionName,
  value?: string,
): Promise<void> {
  const driver = getDriverForMiner(miner);
  if (!driver.capabilities.includes(action)) {
    throw new Error(`Action "${action}" non supportée par le pilote ${driver.label}.`);
  }
  await driver.control(miner.ip, miner.port, action, value);
}
