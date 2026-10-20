/**
 * La monnaie que mine une machine, d'apres l'adresse de son pool. Partage par
 * l'interface (components/CoinLogo) et le serveur (bilan mensuel).
 */

export type Coin = 'BTC' | 'BCH' | 'other';

/** Monnaie minée par un pool, d'après son adresse (ou son nom). */
export function coinOfPool(url?: string | null): Coin {
  const host = (url || '').toLowerCase();
  if (/bch|bitcoincash|bitcoin[ -]cash|molepool/.test(host)) return 'BCH';
  // eCash, DigiByte, Litecoin… : ni logo ni difficulté connus ici.
  if (/xec|ecash|dgb|digibyte|ltc|litecoin|doge/.test(host)) return 'other';
  return 'BTC';
}

export const COIN_NAMES: Record<Coin, [string, string]> = {
  BTC: ['Bitcoin', 'Bitcoin'],
  BCH: ['Bitcoin Cash', 'Bitcoin Cash'],
  other: ['Autre monnaie', 'Other coin'],
};
