/**
 * Une seule echelle de temperature pour tout l'affichage.
 *
 * Seuils de puce des mineurs domestiques (Bitaxe, NerdAxe, puces BM13xx) :
 * des 65 °C on surveille, a 75 °C on agit. Avant, chaque ecran avait les
 * siens (65, 75/85…) et un meme mineur changeait de couleur d'une page a
 * l'autre. Le seuil d'alerte des Parametres reste a part : c'est lui qui
 * declenche les notifications.
 */
export const TEMP_WARN_C = 65;
export const TEMP_CRIT_C = 75;

export type TempLevel = 'ok' | 'warn' | 'crit';

export function tempLevel(celsius: number): TempLevel {
  if (celsius >= TEMP_CRIT_C) return 'crit';
  if (celsius >= TEMP_WARN_C) return 'warn';
  return 'ok';
}

/** Couleur de texte d'une temperature (classes Tailwind, qui suivent le theme). */
export const TEMP_TEXT: Record<TempLevel, string> = {
  ok: 'text-slate-300',
  warn: 'text-amber-400',
  crit: 'font-bold text-rose-500',
};

type Stop = [value: number, color: string];

/** Couleur interpolee entre deux paliers voisins. */
function mix(stops: Stop[], value: number): string {
  if (value <= stops[0][0]) return stops[0][1];
  for (let i = 1; i < stops.length; i++) {
    const [v1, c1] = stops[i];
    if (value > v1) continue;
    const [v0, c0] = stops[i - 1];
    const f = (value - v0) / (v1 - v0);
    const a = parseInt(c0.slice(1), 16);
    const b = parseInt(c1.slice(1), 16);
    const channel = (shift: number) => Math.round(((a >> shift) & 255) + ((((b >> shift) & 255) - ((a >> shift) & 255)) * f));
    return `#${((1 << 24) | (channel(16) << 16) | (channel(8) << 8) | channel(0)).toString(16).slice(1)}`;
  }
  return stops[stops.length - 1][1];
}

/** Bornes de l'echelle de chaleur, en °C. */
export const HEAT_MIN_C = 30;
export const HEAT_MAX_C = 80;

/**
 * Chaleur. Sur fond clair, du creme au brun-rouge ; sur fond sombre, du brun
 * eteint a l'orange lumineux : dans les deux cas, plus c'est chaud, plus la
 * case ressort.
 */
const HEAT_LIGHT: Stop[] = [[30, '#fff7ec'], [36.25, '#fee8c8'], [42.5, '#fdd49e'], [48.75, '#fdbb84'], [55, '#fc8d59'], [61.25, '#ef6548'], [67.5, '#d7301f'], [73.75, '#b30000'], [80, '#7f0000']];
const HEAT_DARK: Stop[] = [[30, '#2a1f1d'], [38, '#4d2418'], [46, '#7a2e14'], [52, '#a33a12'], [57, '#c84e17'], [61, '#e3682a'], [65, '#f38a44'], [72, '#fbb06b'], [80, '#fde3a8']];

/**
 * Ecart d'un mineur a sa propre moyenne : bleu plus froid, rouge plus chaud,
 * gris quand rien ne bouge. Sur fond sombre, l'ecart s'eclaircit au lieu de
 * foncer, pour rester lisible.
 */
const DEVIATION_LIGHT: Stop[] = [[-10, '#1c5cab'], [-6, '#3987e5'], [-3, '#86b6ef'], [-1, '#cde2fb'], [0, '#f0efec'], [1, '#f9d4c6'], [3, '#f2a184'], [6, '#df6247'], [10, '#b23026']];
const DEVIATION_DARK: Stop[] = [[-10, '#86b6ef'], [-6, '#3987e5'], [-3, '#2a5d9c'], [-1, '#2e3d52'], [0, '#383835'], [1, '#553029'], [3, '#94402c'], [6, '#df6247'], [10, '#f2a184']];

/** Etendue de l'echelle d'ecart, en °C de part et d'autre de zero. */
export const DEVIATION_SPAN_C = 10;

export const heatColor = (celsius: number, light: boolean) => mix(light ? HEAT_LIGHT : HEAT_DARK, celsius);

export const deviationColor = (delta: number, light: boolean) => mix(light ? DEVIATION_LIGHT : DEVIATION_DARK, delta);

/** Degrades CSS des legendes, reconstruits depuis les memes paliers. */
function gradient(stops: Stop[], min: number, max: number): string {
  return `linear-gradient(to right, ${stops.map(([value, color]) => `${color} ${(((value - min) / (max - min)) * 100).toFixed(1)}%`).join(', ')})`;
}

export const heatGradient = (light: boolean) => gradient(light ? HEAT_LIGHT : HEAT_DARK, HEAT_MIN_C, HEAT_MAX_C);

export const deviationGradient = (light: boolean) => gradient(light ? DEVIATION_LIGHT : DEVIATION_DARK, -DEVIATION_SPAN_C, DEVIATION_SPAN_C);
