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

/** Apres un echec, on attend avant de reessayer : sinon chaque poll attendait 6 s. */
const FAILURE_BACKOFF_MS = 5 * 60_000;
const failedAt = new Map<string, number>();

/** Date calendaire (AAAA-MM-JJ, heure locale) que designe `day` aujourd'hui. */
function calendarDateOf(day: TempoDay, now = new Date()): string {
  const date = new Date(now);
  if (day === 'yesterday') date.setDate(date.getDate() - 1);
  if (day === 'tomorrow') date.setDate(date.getDate() + 1);
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
}

/**
 * Couleur d'un jour Tempo. `day` vaut « today » ou « tomorrow ».
 *
 * Rend « inconnu » plutot que de lever : l'appelant doit pouvoir continuer.
 * Le cache est indexe par date reelle : une panne de l'API ne fait jamais
 * reutiliser la couleur d'un autre jour.
 */
export async function tempoColour(day: TempoDay = 'today', timeoutMs = 6000): Promise<TempoColour> {
  const key = `${day}:${calendarDateOf(day)}`;
  const known = cache.get(key);
  if (known && Date.now() - known.at < CACHE_TTL_MS) return known.colour;
  if (Date.now() - (failedAt.get(key) ?? 0) < FAILURE_BACKOFF_MS) return known?.colour ?? 'inconnu';

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${API}/${day}`, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) {
      failedAt.set(key, Date.now());
      return known?.colour ?? 'inconnu';
    }
    const payload = await response.json() as { codeJour?: number };
    const colour = CODES[Number(payload?.codeJour)] ?? 'inconnu';
    cache.set(key, { at: Date.now(), colour });
    failedAt.delete(key);
    return colour;
  } catch {
    failedAt.set(key, Date.now());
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

/** Date locale AAAA-MM-JJ (avec zeros), le format de l'API Tempo. */
export function isoDate(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Journee Tempo (date de son debut, 6 h) a laquelle appartient un instant. */
export function tempoDateOf(ts: number): string {
  const date = new Date(ts);
  if (date.getHours() < 6) date.setDate(date.getDate() - 1);
  return isoDate(date);
}

/**
 * Couleurs d'une saison entiere (1er septembre - 31 aout), en une requete :
 * le cout d'un mois passe en demande une trentaine. Les jours passes ne
 * changent plus ; on ne relit la saison que pour y trouver un jour encore
 * absent (aujourd'hui, demain), au plus toutes les 30 minutes.
 */
const SEASON_API = 'https://www.api-couleur-tempo.fr/api/joursTempo';
const seasons = new Map<string, { at: number; colours: Map<string, TempoColour> }>();
const seasonFailedAt = new Map<string, number>();
const seasonInFlight = new Map<string, Promise<void>>();

function seasonOf(date: string): string {
  const [year, month] = date.split('-').map(Number);
  return month >= 9 ? `${year}-${year + 1}` : `${year - 1}-${year}`;
}

async function loadSeason(period: string, timeoutMs: number): Promise<void> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`${SEASON_API}?periode=${encodeURIComponent(period)}`, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
    if (!response.ok) {
      seasonFailedAt.set(period, Date.now());
      return;
    }
    const days = await response.json() as Array<{ dateJour?: string; codeJour?: number }>;
    const colours = new Map<string, TempoColour>();
    for (const day of Array.isArray(days) ? days : []) {
      if (typeof day?.dateJour === 'string') colours.set(day.dateJour, CODES[Number(day.codeJour)] ?? 'inconnu');
    }
    seasons.set(period, { at: Date.now(), colours });
    seasonFailedAt.delete(period);
  } catch {
    seasonFailedAt.set(period, Date.now());
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Couleur de la journee Tempo qui commence le `date` (AAAA-MM-JJ) a 6 h.
 * « inconnu » si l'API ne la connait pas (encore) ou ne repond pas.
 */
export async function tempoColourOn(date: string, timeoutMs = 8000): Promise<TempoColour> {
  const period = seasonOf(date);
  const cached = seasons.get(period);
  const known = cached?.colours.get(date);
  if (known && known !== 'inconnu') return known;
  if (cached && Date.now() - cached.at < CACHE_TTL_MS) return 'inconnu';
  if (Date.now() - (seasonFailedAt.get(period) ?? 0) < FAILURE_BACKOFF_MS) return known ?? 'inconnu';

  let pending = seasonInFlight.get(period);
  if (!pending) {
    pending = loadSeason(period, timeoutMs).finally(() => seasonInFlight.delete(period));
    seasonInFlight.set(period, pending);
  }
  await pending;
  return seasons.get(period)?.colours.get(date) ?? 'inconnu';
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
