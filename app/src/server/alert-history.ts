import { appendAlertEventRow, readAlertEventRows, readLastAlertEventTs, resolveAlertEventRows } from './app-store-db';

export type AlertEvent = {
  ts: number;
  type: 'thermal' | 'hashrate-drop' | 'pool-down' | 'anomaly' | 'offline' | 'daily-report' | 'monthly-report' | 'maintenance'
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
