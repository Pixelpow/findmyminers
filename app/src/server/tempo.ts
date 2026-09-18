/**
 * Couleur du jour Tempo (EDF, France).
 *
 * Le tarif Tempo fait varier le prix du kWh d'un facteur six entre un jour
 * bleu et les heures pleines d'un jour rouge. Miner un jour rouge coute donc
 * cher pour exactement le meme nombre de satoshis. La couleur du lendemain
 * etant publiee la veille, l'appareil peut s'arreter tout seul.
 *
 * Fonctionnalite optionnelle et francaise : elle ne s'active que si
 * l'utilisateur le demande, et une panne de l'API ne doit jamais mettre une
 * flotte en veille par accident — dans le doute, on mine.
 *
 * Source : https://www.api-couleur-tempo.fr — API publique, sans cle.
 */
export type TempoColour = 'bleu' | 'blanc' | 'rouge' | 'inconnu';

/** Jour interroge : l'API expose hier, aujourd'hui et demain. */
export type TempoDay = 'yesterday' | 'today' | 'tomorrow';

const API = 'https://www.api-couleur-tempo.fr/api/jourTempo';
const CACHE_TTL_MS = 30 * 60_000;

const CODES: Record<number, TempoColour> = { 1: 'bleu', 2: 'blanc', 3: 'rouge' };

type Entry = { at: number; colour: TempoColour };
const cache = new Map<string, Entry>();

/**
 * Couleur d'un jour Tempo. `day` vaut « today » ou « tomorrow ».
 *
 * Rend « inconnu » plutot que de lever : l'appelant doit pouvoir continuer.
 */
export async function tempoColour(day: TempoDay = 'today', timeoutMs = 6000): Promise<TempoColour> {
  const known = cache.get(day);
  if (known && Date.now() - known.at < CACHE_TTL_MS) return known.colour;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${API}/${day}`, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) return known?.colour ?? 'inconnu';
    const payload = await response.json() as { codeJour?: number };
    const colour = CODES[Number(payload?.codeJour)] ?? 'inconnu';
    cache.set(day, { at: Date.now(), colour });
    return colour;
  } catch {
    // Pool ou reseau injoignable : on garde la derniere couleur connue, et a
    // defaut « inconnu », qui ne declenche aucune mise en veille.
    return known?.colour ?? 'inconnu';
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Une journee Tempo court de 6 h a 6 h, pas de minuit a minuit.
 *
 * Entre minuit et 6 h du matin, la couleur en vigueur est donc celle du jour
 * calendaire precedent : c'est le « yesterday » de l'API, pas son « today ».
 * Se tromper la-dessus fait miner six heures au tarif rouge, ou arreter la
 * flotte six heures pour rien.
 */
export function tempoDayKey(now = new Date()): TempoDay {
  return now.getHours() < 6 ? 'yesterday' : 'today';
}

/** Les couleurs sur lesquelles l'utilisateur veut mettre sa flotte en veille. */
export type TempoIdleConfig = {
  enabled: boolean;
  /** Par defaut, seuls les jours rouges. */
  colours?: TempoColour[];
};

/** Faut-il etre en veille maintenant, au vu de la couleur du jour ? */
export async function tempoWantsIdle(config: TempoIdleConfig | undefined): Promise<boolean> {
  if (!config?.enabled) return false;
  const wanted = config.colours?.length ? config.colours : ['rouge' as TempoColour];
  const colour = await tempoColour(tempoDayKey());
  // « inconnu » ne met jamais en veille : dans le doute, on mine.
  return colour !== 'inconnu' && wanted.includes(colour);
}
