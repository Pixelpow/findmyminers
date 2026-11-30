/**
 * High-level miner control.
 *
 * Routes an action to the right driver (via the registry), or — when the miner
 * is agent-managed and unreachable from the server — queues it for the on-prem
 * agent to execute. Every action is recorded in the event history.
 */
import { remoteControlBlocker } from '@/server/agent-link';
import { orgHasTwoFactor } from '@/server/saas-auth';
import { controlMiner, isActionSupported, getDriverForMiner, type DriverActionName } from '@/server/drivers';
import type { MinerNode } from '@/server/miner-config';
import { appendMinerEvent } from '@/server/event-history';
import { enqueueAgentCommand } from '@/server/command-queue';
import { checkHardwareValue } from '@/server/hardware-limits';
import { isFirmwareUpdating } from '@/server/firmware-lock';

/** Action names accepted by the control endpoints (= driver capabilities). */
export type MinerActionName = DriverActionName;

/** Whether a given miner's driver can perform an action. */
export function isMinerActionSupported(miner: Pick<MinerNode, 'protocol'>, action: MinerActionName): boolean {
  return isActionSupported(miner, action);
}

export function unsupportedReason(miner: Pick<MinerNode, 'protocol'>, action: MinerActionName): string {
  return `Action "${action}" non supportée par le pilote ${getDriverForMiner(miner).label}.`;
}

export function controlMessage(action: MinerActionName, value?: string): string {
  switch (action) {
    case 'fan':
      return `Fan speed set to ${value ?? 'custom'}%.`;
    case 'mode':
      return `Performance mode changed to ${value === '0' ? 'low' : value === '2' ? 'high' : 'normal'}.`;
    case 'target-temp':
      return `Target temperature set to ${value ?? 'unknown'}°C.`;
    case 'smart-speed':
      return `Smart fan control ${value === '1' ? 'enabled' : 'disabled'}.`;
    case 'switchpool':
      return `Pool switch requested to slot ${value ?? 'unknown'}.`;
    case 'setpool': {
      try {
        const pool = JSON.parse(value || '{}') as { url?: string };
        return `Pool reconfiguré vers ${pool.url || 'endpoint inconnu'}.`;
      } catch {
        return 'Pool reconfiguré.';
      }
    }
    case 'setfallback': {
      try {
        const pool = JSON.parse(value || '{}') as { url?: string };
        return `Pool de secours réglé sur ${pool.url || 'endpoint inconnu'}.`;
      } catch {
        return 'Pool de secours reconfiguré.';
      }
    }
    case 'frequency':
      return `Frequency set to ${value ?? 'unknown'} MHz.`;
    case 'voltage':
      return `Core voltage set to ${value ?? 'unknown'} mV.`;
    case 'led':
      return 'LED toggled.';
    case 'reboot':
      return 'Miner reboot requested.';
    case 'pause':
      return 'Mining paused: chip powered down.';
    case 'resume':
      return 'Mining resumed.';
    case 'shutdown':
      return 'Board powered down (NerdQAxe shutdown).';
    default:
      return `Control action ${action} executed.`;
  }
}

export async function executeMinerAction(args: {
  miner: MinerNode;
  orgId: string;
  action: MinerActionName;
  value?: string;
  /** Pas d'entree au journal (points du banc d'essai, voir server/autotune). */
  quiet?: boolean;
}): Promise<{ ok: true; queued?: boolean; commandId?: string }> {
  const { miner, orgId, action } = args;

  if (!isActionSupported(miner, action)) {
    throw new Error(unsupportedReason(miner, action));
  }
  // Pas de commande pendant que le mineur recoit son firmware : un
  // redemarrage ou un reglage en plein envoi le ferait echouer.
  if (isFirmwareUpdating(orgId, miner.id)) {
    throw new Error(`Mise à jour du firmware en cours sur ${miner.name} : réessaie quand elle sera terminée.`);
  }

  // Bornes materielles : aucune valeur hors plage ne part vers un mineur,
  // quelle que soit la route qui l'a demandee.
  const value = checkHardwareValue({ miner, orgId, action, value: args.value });

  // Agent-managed miners: queue the command for the on-prem agent instead of
  // trying (and failing) to reach the LAN directly from the server.
  if (miner.managedBy === 'agent') {
    // Rien n'est mis en attente si l'appli de la maison est muette, ou si
    // elle n'a pas autorise le pilotage a distance : c'est elle qui decide.
    const blocker = remoteControlBlocker(orgId);
    if (blocker) throw new Error(blocker);
    // Et seulement si chaque compte de l'organisation a un second facteur.
    if (!(await orgHasTwoFactor(orgId))) {
      throw new Error('Le pilotage à distance exige la double authentification. Active-la dans Paramètres › Accès à distance.');
    }
    const commandId = enqueueAgentCommand(orgId, miner, action, value);
    await appendMinerEvent({
      ts: Date.now(),
      type: `control-${action}`,
      category: 'action',
      severity: action === 'reboot' ? 'warning' : 'info',
      minerId: miner.id,
      minerName: miner.name,
      message: `${controlMessage(action, value)} (queued for agent)`,
      metadata: value ? { value } : undefined,
    }, orgId, {
      dedupeKey: `${miner.id}:control:${action}:${value || ''}`,
      dedupeWindowMs: 5_000,
    });
    return { ok: true, queued: true, commandId };
  }

  await controlMiner(miner, action, value);
  if (args.quiet) return { ok: true };

  await appendMinerEvent({
    ts: Date.now(),
    type: `control-${action}`,
    category: 'action',
    severity: action === 'reboot' ? 'warning' : 'info',
    minerId: miner.id,
    minerName: miner.name,
    message: controlMessage(action, value),
    metadata: value ? { value } : undefined,
  }, orgId, {
    dedupeKey: `${miner.id}:control:${action}:${value || ''}`,
    dedupeWindowMs: 5_000,
  });

  return { ok: true };
}
