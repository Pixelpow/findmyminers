/**
 * Boucle serveur : ce qui doit tourner meme quand aucun navigateur n'est
 * ouvert.
 *
 * Avant, tout partait du poll declenche par le tableau de bord : PC allume
 * mais navigateur ferme, aucune alerte ne partait si un mineur chauffait ou
 * tombait, et ni le filet thermique, ni le planning d'overclock, ni Tempo, ni
 * la veille programmee ne s'appliquaient. Desormais, toutes les 20 s :
 *   1. poll de la flotte (planning, veille, Tempo, filet thermique, reboot) ;
 *   2. evaluation des alertes pour chaque mineur.
 *
 * Demarree une fois au lancement du serveur (src/instrumentation.ts).
 * Desactivee en mode demo, ou avec DISABLE_BACKGROUND_LOOP=1.
 */
import { listOrgIdsForBackground } from '@/server/saas-auth';
import { readDashboardConfig } from '@/server/miner-config';
import { getFleetPayload } from '@/server/fleet-service';
import { evaluateFleetAlerts } from '@/server/alerts';
import { maybeRunNightlyBackup } from '@/server/backup';
import { orgHasAgent } from '@/server/agent-link';
import { pushToCloud } from '@/server/cloud-link';

const LOOP_INTERVAL_MS = 20_000;
const FIRST_RUN_DELAY_MS = 5_000;
/** Un poll declenche par un navigateur il y a moins de 10 s fait l'affaire. */
const REUSE_POLL_MAX_AGE_MS = 10_000;

type LoopGlobal = typeof globalThis & { __findMyMinersLoop?: NodeJS.Timeout; __findMyMinersLastCycle?: number };

async function runCycle(): Promise<void> {
  for (const orgId of await listOrgIdsForBackground()) {
    try {
      // Serveur central : une organisation reliee est surveillee par son
      // appli de la maison, qui envoie deja ses propres alertes.
      if (process.env.LOCAL_MODE !== '1' && orgHasAgent(orgId)) continue;
      const config = await readDashboardConfig(orgId);
      if (!config.miners.some((miner) => miner.enabled)) continue;
      const payload = await getFleetPayload(orgId, { maxAgeMs: REUSE_POLL_MAX_AGE_MS });
      await evaluateFleetAlerts(orgId, config, payload.fleet);
      // Appli de la maison reliee a un compte : elle envoie l'etat de la
      // flotte au serveur central et execute les ordres autorises.
      if (process.env.LOCAL_MODE === '1') await pushToCloud(orgId, config, payload);
    } catch (error) {
      console.error(`[boucle] ${orgId} : ${(error as Error).message}`);
    }
  }
}

export function startBackgroundLoop(): void {
  if (process.env.DEMO_MODE === '1' || process.env.DISABLE_BACKGROUND_LOOP === '1') return;
  const shared = globalThis as LoopGlobal;
  // Un seul exemplaire, meme si le module est recharge (developpement).
  if (shared.__findMyMinersLoop) return;

  let running = false;
  const tick = async () => {
    if (running) return; // un cycle lent ne doit pas se chevaucher avec le suivant
    running = true;
    try {
      await runCycle();
      // Heure du dernier cycle abouti : /api/health la publie, et le script
      // de surveillance s'en sert pour reperer une boucle figee.
      shared.__findMyMinersLastCycle = Date.now();
      maybeRunNightlyBackup();
    } finally {
      running = false;
    }
  };

  shared.__findMyMinersLoop = setInterval(() => { void tick(); }, LOOP_INTERVAL_MS);
  setTimeout(() => { void tick(); }, FIRST_RUN_DELAY_MS);
  console.log('[boucle] Surveillance active : alertes et automatismes tournent même navigateur fermé.');
}
