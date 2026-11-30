import {
  appendAlertEventRow,
  clearAlertEventRows,
  deleteAlertEventRows,
  readAlertEventRows,
  readLastAlertEventTs,
  resolveAlertEventRows,
  type AlertEventRef,
} from './app-store-db';

export type { AlertEventRef };

export type AlertEvent = {
  ts: number;
  type: 'thermal' | 'hashrate-drop' | 'pool-down' | 'anomaly' | 'offline' | 'daily-report' | 'weekly-report' | 'monthly-report' | 'maintenance'
    | 'chip-errors' | 'chip-weak' | 'chip-hot';
  minerId: string;
  minerName: string;
  message: string;
  resolved?: boolean;
};

export async function readAlertHistory(orgId = 'public'): Promise<AlertEvent[]> {
  const effectiveOrgId = orgId || 'public';
  return readAlertEventRows(effectiveOrgId);
}

/** Dernier envoi d'un type d'alerte, ou null : survit aux redemarrages. */
export async function lastAlertAt(orgId: string, type: AlertEvent['type']): Promise<number | null> {
  return readLastAlertEventTs(orgId || 'public', type);
}

export async function appendAlertEvent(event: AlertEvent, orgId = 'public'): Promise<void> {
  const effectiveOrgId = orgId || 'public';
  appendAlertEventRow(effectiveOrgId, event);
}

/** Marque comme resolues les alertes encore ouvertes de ce type, pour ce mineur. */
export async function markAlertsResolved(orgId: string, minerId: string, type: AlertEvent['type']): Promise<void> {
  resolveAlertEventRows(orgId || 'public', minerId, type);
}

/**
 * Efface des envois du journal (page Alertes). Les alertes continuent comme
 * avant, et un rapport efface ne repart pas : lastAlertAt garde son envoi.
 */
export async function deleteAlertEvents(orgId: string, refs: AlertEventRef[]): Promise<number> {
  return deleteAlertEventRows(orgId || 'public', refs);
}

/** Vide le journal d'alertes, aux memes conditions. */
export async function clearAlertHistory(orgId: string): Promise<number> {
  return clearAlertEventRows(orgId || 'public');
}
