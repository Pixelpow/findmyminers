/**
 * La monnaie que mine chaque machine, d'après l'adresse de son pool, et son
 * logo.
 *
 * Logos officiels : Bitcoin, ₿ blanc penché à droite sur disque orange
 * #F7931A (logo du domaine public) ; Bitcoin Cash, le même ₿ penché à gauche
 * sur disque vert #0AC18E (charte de bitcoincash.org). Tracé du ₿ :
 * cryptocurrency-icons (CC0).
 */

import { COIN_NAMES, TICKER_NAMES, type Coin } from '@/lib/coins';

// Detection de la monnaie : lib/coins (partagee avec le serveur).
export { coinOfPool, COIN_NAMES, type Coin } from '@/lib/coins';

const B_PATH = 'M23.189 14.02c.314-2.096-1.283-3.223-3.465-3.975l.708-2.84-1.728-.43-.69 2.765c-.454-.114-.92-.22-1.385-.326l.695-2.783L15.596 6l-.708 2.839c-.376-.086-.746-.17-1.104-.26l.002-.009-2.384-.595-.46 1.846s1.283.294 1.256.312c.7.175.826.638.805 1.006l-.806 3.235c.048.012.11.03.18.057l-.183-.045-1.13 4.532c-.086.212-.303.531-.793.41.018.025-1.256-.313-1.256-.313l-.858 1.978 2.25.561c.418.105.828.215 1.231.318l-.715 2.872 1.727.43.708-2.84c.472.127.93.245 1.378.357l-.706 2.828 1.728.43.715-2.866c2.948.558 5.164.333 6.097-2.333.752-2.146-.037-3.385-1.588-4.192 1.13-.26 1.98-1.003 2.207-2.538zm-3.95 5.538c-.533 2.147-4.148.986-5.32.695l.95-3.805c1.172.293 4.929.872 4.37 3.11zm.535-5.569c-.487 1.953-3.495.96-4.47.717l.86-3.45c.975.243 4.118.696 3.61 2.733z';

const COIN_COLORS: Record<'BTC' | 'BCH', string> = { BTC: '#F7931A', BCH: '#0AC18E' };

/** Logo de la monnaie ; rien pour une monnaie inconnue. */
export function CoinLogo({ coin, size = 16, className = '', ticker }: { coin: Coin; size?: number; className?: string; ticker?: string | null }) {
  // Monnaie reconnue mais sans logo ici (eCash, DigiByte, ECX…) : son sigle,
  // sur un disque neutre. Inconnue : rien.
  if (coin === 'other') {
    if (!ticker) return null;
    const label = TICKER_NAMES[ticker] ?? ticker;
    return (
      <svg width={size} height={size} viewBox="0 0 32 32" className={`shrink-0 ${className}`} role="img" aria-label={label}>
        <title>{label}</title>
        <circle cx="16" cy="16" r="16" fill="var(--muted-3, #646A71)" />
        <text x="16" y="21" textAnchor="middle" fontSize={ticker.length > 3 ? 10 : 12} fontWeight="700" fontFamily="system-ui, sans-serif" fill="#FFF">{ticker.slice(0, 4)}</text>
      </svg>
    );
  }
  const name = COIN_NAMES[coin][0];
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" className={`shrink-0 ${className}`} role="img" aria-label={name}>
      <title>{name}</title>
      <circle cx="16" cy="16" r="16" fill={COIN_COLORS[coin]} />
      {/* Le ₿ de Bitcoin penche à droite ; celui de Bitcoin Cash, à gauche. */}
      <path fill="#FFF" d={B_PATH} transform={coin === 'BCH' ? 'rotate(-28 16 16)' : undefined} />
    </svg>
  );
}
