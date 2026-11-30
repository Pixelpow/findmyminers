/**
 * Shared formatting utilities used across dashboard pages.
 *
 * Règle de formatage des nombres : un seul séparateur décimal dans toute
 * l'interface, celui de la langue choisie (virgule en français, point en
 * anglais), et pas de séparateur de milliers. Tout nombre affiché passe par
 * `num()` : un `toFixed()` écrit en dur ressortirait avec un point au milieu
 * de nombres à virgule.
 */

let decimalComma = true;

/** Appelé par le fournisseur de langue (lib/i18n) à chaque changement. */
export function setNumberLocale(lang: 'fr' | 'en'): void {
  decimalComma = lang === 'fr';
}

/** Nombre à décimales fixes, avec le séparateur de la langue : « 21,2 » ou « 21.2 ». */
export function num(value: number, decimals = 0): string {
  const out = value.toFixed(decimals);
  return decimalComma ? out.replace('.', ',') : out;
}

/** Nombre → chaîne, zéros de fin retirés (après la virgule seulement). */
function fixed(value: number, decimals: number): string {
  const out = value.toFixed(decimals);
  const trimmed = out.includes('.') ? out.replace(/0+$/, '').replace(/\.$/, '') : out;
  return decimalComma ? trimmed.replace('.', ',') : trimmed;
}

/**
 * Adresse de paiement raccourcie : « bc1qxy…k3f9a2 ». Le nom d'ouvrier
 * (« .bitaxe ») reste lisible ; l'adresse entière n'a pas à s'afficher sur un
 * écran qu'on montre ou qu'on partage.
 */
export function shortAddress(key: string | null | undefined): string {
  if (!key) return '—';
  const [wallet, ...rest] = key.split('.');
  const worker = rest.length ? `.${rest.join('.')}` : '';
  return wallet.length > 18 ? `${wallet.slice(0, 6)}…${wallet.slice(-6)}${worker}` : key;
}

/** Format hashrate from TH/s to the most readable unit. */
export function fmtHash(ths: number): string {
  if (ths >= 1) return `${num(ths, 2)} TH/s`;
  if (ths >= 0.001) return `${num(ths * 1000, 1)} GH/s`;
  if (ths > 0) return `${num(ths * 1e6, 0)} MH/s`;
  return '0 H/s';
}

/** Format a large number with K/M/G/T/P/E suffixes. */
export function fmtCompact(value: number | null | undefined, digits = 1): string {
  if (value == null || !Number.isFinite(value) || value <= 0) return '—';
  const suffixes = ['', 'K', 'M', 'G', 'T', 'P', 'E'];
  let scaled = value;
  let suffixIndex = 0;
  while (scaled >= 1000 && suffixIndex < suffixes.length - 1) {
    scaled /= 1000;
    suffixIndex += 1;
  }
  const decimals = suffixIndex === 0 ? 0 : scaled >= 100 ? 0 : scaled >= 10 ? 1 : digits;
  return `${fixed(scaled, decimals)}${suffixes[suffixIndex]}`;
}

/** Format a difficulty value with K/M/G/T/P/E suffixes. */
export function formatDiff(value: number | null | undefined): string {
  if (!value || value <= 0) return '—';
  const suffixes = ['', 'K', 'M', 'G', 'T', 'P', 'E'];
  let scaled = value;
  let suffixIndex = 0;
  while (scaled >= 1000 && suffixIndex < suffixes.length - 1) {
    scaled /= 1000;
    suffixIndex += 1;
  }
  if (suffixIndex === 0) {
    return String(Math.round(scaled));
  }
  const decimals = scaled >= 100 ? 0 : scaled >= 10 ? 1 : 2;
  return `${fixed(scaled, decimals)}${suffixes[suffixIndex]}`;
}

/** Montant en euros : « 1,24 € » en français, « €1.24 » en anglais ; sans centimes au-delà de 100. */
export function fmtEur(value: number | null | undefined, decimals?: number): string {
  if (value == null || !Number.isFinite(value)) return '—';
  const amount = num(value, decimals ?? (Math.abs(value) >= 100 ? 0 : 2));
  return decimalComma ? `${amount} €` : `€${amount}`;
}

/** Format a number with fixed decimals, returning '—' for invalid values. */
export function fmt(value: number | undefined, digits = 2): string {
  if (value == null || Number.isNaN(value)) return '—';
  return num(value, digits);
}

/** Format a timestamp as relative time (e.g. "2 h ago" / « il y a 2 h »). */
export function formatTime(ts: number, lang: 'fr' | 'en' = 'en'): string {
  const date = new Date(ts);
  const now = new Date();
  const diff = now.getTime() - ts;
  const fr = lang === 'fr';
  const locale = fr ? 'fr-FR' : 'en-US';
  if (diff < 60_000) return fr ? 'à l’instant' : 'just now';
  if (diff < 3_600_000) {
    const m = Math.floor(diff / 60_000);
    return fr ? `il y a ${m} min` : `${m} min ago`;
  }
  if (diff < 86_400_000) {
    const h = Math.floor(diff / 3_600_000);
    return fr ? `il y a ${h} h` : `${h} h ago`;
  }
  if (date.toDateString() === now.toDateString())
    return date.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
  return `${date.toLocaleDateString(locale, { month: 'short', day: 'numeric' })} ${date.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })}`;
}

/** Format a timestamp as a locale date string. */
export function formatDate(value: number | null | undefined): string {
  if (!value) return '—';
  return new Date(value).toLocaleString();
}

/** Return a CSS color variable based on temperature severity. */
export function tempColor(value: number): string {
  if (value >= 85) return 'var(--danger)';
  if (value >= 70) return 'var(--warning)';
  return 'var(--success)';
}

/** Return a CSS color variable based on health score. */
export function healthColor(score: number): string {
  if (score >= 80) return 'var(--success)';
  if (score >= 55) return 'var(--warning)';
  return 'var(--danger)';
}
