/**
 * Mineur en pleine mise a jour de firmware (voir server/firmware-ota).
 *
 * Module feuille, sans import : commandes, poll, redemarrage automatique,
 * alertes et banc d'essai le consultent sans creer de cycle avec le module
 * qui conduit la mise a jour.
 */

/** Apres la mise a jour, le hashrate remonte : ni alerte ni redemarrage auto pendant ce temps. */
const SETTLE_AFTER_MS = 3 * 60 * 1000;

type Lock = { active: boolean; quietUntil: number };
type Shared = typeof globalThis & { __fmmFirmwareLock?: Map<string, Lock> };

function locks(): Map<string, Lock> {
  const shared = globalThis as Shared;
  shared.__fmmFirmwareLock ??= new Map();
  return shared.__fmmFirmwareLock;
}

const keyOf = (orgId: string, minerId: string) => `${orgId || 'public'}:${minerId}`;

/** La mise a jour tourne : aucune commande ni aucun poll ne doit la deranger. */
export function isFirmwareUpdating(orgId: string, minerId: string): boolean {
  return locks().get(keyOf(orgId, minerId))?.active === true;
}

/** Pendant la mise a jour et les minutes qui suivent : coupure et hashrate bas sont attendus. */
export function isFirmwareSettling(orgId: string, minerId: string): boolean {
  const lock = locks().get(keyOf(orgId, minerId));
  return Boolean(lock && (lock.active || Date.now() < lock.quietUntil));
}

export function beginFirmwareUpdate(orgId: string, minerId: string): void {
  locks().set(keyOf(orgId, minerId), { active: true, quietUntil: Infinity });
}

export function endFirmwareUpdate(orgId: string, minerId: string): void {
  locks().set(keyOf(orgId, minerId), { active: false, quietUntil: Date.now() + SETTLE_AFTER_MS });
}

/**
 * Redemarrage voulu hors mise a jour (reprise d'un NerdQAxe arrete, voir
 * server/miner-power) : la coupure et le hashrate qui remonte sont attendus,
 * comme apres un firmware.
 */
export function expectRestart(orgId: string, minerId: string): void {
  if (isFirmwareUpdating(orgId, minerId)) return;
  locks().set(keyOf(orgId, minerId), { active: false, quietUntil: Date.now() + SETTLE_AFTER_MS });
}
