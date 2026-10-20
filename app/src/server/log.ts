/**
 * Journal du serveur (la fenetre « FindMyMiners ») : un automatisme qui
 * echoue le dit, au lieu d'echouer en silence. Un meme message ne revient
 * qu'une fois par heure, pour ne pas noyer la fenetre quand une panne dure.
 */
const REPEAT_AFTER_MS = 60 * 60 * 1000;
const lastLogged = new Map<string, number>();

export function logWarning(message: string): void {
  const now = Date.now();
  if (now - (lastLogged.get(message) ?? 0) < REPEAT_AFTER_MS) return;
  if (lastLogged.size > 500) {
    for (const [key, at] of lastLogged) if (now - at >= REPEAT_AFTER_MS) lastLogged.delete(key);
  }
  lastLogged.set(message, now);
  console.warn(message);
}

/** Gestionnaire de `.catch()` : « [scope] ce qui a echoue : raison ». */
export function warnFailure(scope: string, what: string): (error: unknown) => void {
  return (error) => logWarning(`[${scope}] ${what} : ${error instanceof Error ? error.message : String(error)}`);
}
