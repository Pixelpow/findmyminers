/**
 * Pools de secours (page Pools) : celui de chaque mineur, face a son pool
 * principal.
 *
 * Un secours ne sert que s'il mine la meme monnaie : un mineur BCH qui bascule
 * sur un pool Bitcoin y envoie une adresse Bitcoin Cash, et tout son travail
 * est perdu (vu le 2026-10-20 sur cinq machines sur neuf). Un secours
 * identique au pool principal ne sert a rien non plus.
 */
import { useCallback, useMemo } from 'react';
import { LifeBuoy } from 'lucide-react';
import { useSmartPolling } from '@/lib/use-smart-polling';
import { useT } from '@/lib/i18n';
import { CoinLogo, coinOfPool, type Coin } from '@/components/CoinLogo';

export type FallbackFleetMiner = {
  id: string;
  name: string;
  online: boolean;
  poolUrl?: string;
  fallbackPoolUrl?: string;
  usingFallback?: boolean;
  accountKey?: string;
  capabilities?: string[];
};

type Verdict = 'ok' | 'missing' | 'same' | 'wrong-coin' | 'unsupported';

/** « stratum+tcp://hote:port » → « hote:port ». */
function endpoint(url?: string): string {
  return (url || '').trim().toLowerCase().replace(/^[a-z+]+:\/\//, '').replace(/\/.*$/, '');
}

export function fallbackVerdict(miner: FallbackFleetMiner): Verdict {
  if (!(miner.capabilities || []).includes('setfallback')) return 'unsupported';
  if (!miner.fallbackPoolUrl) return 'missing';
  if (endpoint(miner.fallbackPoolUrl) === endpoint(miner.poolUrl)) return 'same';
  if (coinOfPool(miner.fallbackPoolUrl) !== coinOfPool(miner.poolUrl)) return 'wrong-coin';
  return 'ok';
}

const VERDICT_META: Record<Verdict, { fr: string; en: string; cls: string }> = {
  ok: { fr: 'OK', en: 'OK', cls: 'border-emerald-400/30 text-emerald-300' },
  missing: { fr: 'aucun secours', en: 'no backup', cls: 'border-amber-400/30 text-amber-300' },
  same: { fr: 'identique au principal', en: 'same as primary', cls: 'border-amber-400/30 text-amber-300' },
  'wrong-coin': { fr: 'autre monnaie : travail perdu', en: 'other coin: work lost', cls: 'border-rose-400/40 text-rose-300' },
  unsupported: { fr: 'non réglable ici', en: 'not settable here', cls: 'border-white/10 text-slate-500' },
};

function PoolCell({ url }: { url?: string }) {
  if (!url) return <span className="text-slate-600">—</span>;
  return (
    <span className="inline-flex items-center gap-1.5 min-w-0">
      <CoinLogo coin={coinOfPool(url)} size={13} />
      <span className="truncate font-mono">{endpoint(url)}</span>
    </span>
  );
}

export default function FallbackPoolsPanel({ onFix }: {
  /** Ouvre la fenetre « Appliquer » sur le secours conseille pour cette monnaie. */
  onFix: (args: { coin: Coin; minerIds: string[]; wallet?: string }) => void;
}) {
  const t = useT();
  const fetchFleet = useCallback(async () => {
    const res = await fetch('/api/miner/fleet');
    if (!res.ok) throw new Error('Flotte indisponible');
    return res.json() as Promise<{ fleet?: FallbackFleetMiner[] }>;
  }, []);
  const { data } = useSmartPolling(fetchFleet, { intervalMs: 30_000, cacheKey: 'fleet' });
  const miners = useMemo(() => (data?.fleet || []).filter((m) => m.poolUrl), [data]);

  // A corriger, par monnaie du pool principal.
  const toFix = useMemo(() => {
    const groups = new Map<Coin, FallbackFleetMiner[]>();
    for (const miner of miners) {
      const verdict = fallbackVerdict(miner);
      if (verdict === 'ok' || verdict === 'unsupported') continue;
      const coin = coinOfPool(miner.poolUrl);
      if (coin === 'other') continue;
      groups.set(coin, [...(groups.get(coin) ?? []), miner]);
    }
    return [...groups.entries()];
  }, [miners]);

  if (!miners.length) return null;

  return (
    <section className="nova-glass p-5">
      <div className="flex flex-wrap items-center gap-2 mb-1">
        <LifeBuoy className="w-4 h-4 text-btc-500" />
        <h2 className="panel-title m-0">{t('Pools de secours', 'Backup pools')}</h2>
      </div>
      <p className="text-[12.5px] text-slate-400 leading-relaxed mb-3 max-w-3xl">
        {t(
          'Si le pool principal tombe, chaque mineur bascule seul sur son secours. Il doit miner la même monnaie : sinon l’adresse envoyée ne correspond pas, et tout le travail est perdu.',
          'If the primary pool goes down, each miner switches to its backup on its own. It must mine the same coin: otherwise the address sent does not match, and all the work is lost.',
        )}
      </p>
      <div className="overflow-x-auto">
        <table className="w-full text-[12px]">
          <thead>
            <tr className="text-left text-[11px] text-slate-500">
              <th className="font-normal py-1.5 pr-3">{t('Mineur', 'Miner')}</th>
              <th className="font-normal py-1.5 pr-3">{t('Pool principal', 'Primary pool')}</th>
              <th className="font-normal py-1.5 pr-3">{t('Secours', 'Backup')}</th>
              <th className="font-normal py-1.5">{t('État', 'Status')}</th>
            </tr>
          </thead>
          <tbody>
            {miners.map((miner) => {
              const verdict = fallbackVerdict(miner);
              const meta = VERDICT_META[verdict];
              return (
                <tr key={miner.id} className="border-t border-white/5">
                  <td className="py-1.5 pr-3 text-slate-200 whitespace-nowrap">{miner.name}</td>
                  <td className="py-1.5 pr-3 text-slate-400 max-w-[220px]"><PoolCell url={miner.poolUrl} /></td>
                  <td className="py-1.5 pr-3 text-slate-400 max-w-[220px]"><PoolCell url={miner.fallbackPoolUrl} /></td>
                  <td className="py-1.5 whitespace-nowrap">
                    <span className={`text-[11px] px-1.5 py-0.5 rounded border ${meta.cls}`}>{t(meta.fr, meta.en)}</span>
                    {miner.usingFallback && (
                      <span className="ml-1.5 text-[11px] px-1.5 py-0.5 rounded border border-amber-400/30 text-amber-300">{t('sur le secours en ce moment', 'on backup right now')}</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {toFix.length > 0 && (
        <div className="flex flex-wrap gap-2 mt-3">
          {toFix.map(([coin, list]) => {
            // L'adresse la plus courante du groupe : celle que recevra le secours.
            const wallets = list.map((m) => (m.accountKey || '').split('.')[0]).filter(Boolean);
            const wallet = wallets.sort((a, b) => wallets.filter((w) => w === b).length - wallets.filter((w) => w === a).length)[0];
            return (
              <button
                key={coin}
                type="button"
                onClick={() => onFix({ coin, minerIds: list.map((m) => m.id), wallet })}
                className="focus-ring inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-[12.5px] font-semibold bg-btc-500/10 text-btc-400 border border-btc-500/25 hover:bg-btc-500/20"
              >
                <CoinLogo coin={coin} size={14} />
                {t(`Corriger le secours de ${list.length} mineur${list.length > 1 ? 's' : ''}`, `Fix the backup of ${list.length} miner${list.length > 1 ? 's' : ''}`)}
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}
