/**
 * Écran d'ambiance : la flotte en très grand, pour une tablette ou un vieil
 * écran posé près des mineurs. Trois chiffres, l'état de chaque machine, et
 * rien à cliquer. Lecture seule : la page ne fait qu'interroger la flotte.
 */
import Head from 'next/head';
import { num } from '@/lib/format';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { useT } from '@/lib/i18n';
import { useSmartPolling } from '@/lib/use-smart-polling';
import { distinctNames } from '@/lib/miner-names';

type Miner = {
  id: string;
  name: string;
  ip?: string;
  online: boolean;
  latest?: { hashrateTHs?: number; tempAvg?: number; powerW?: number } | null;
  chips?: { errorRatePct?: number } | null;
};
type Fleet = {
  fleet: Miner[];
  totals: { miners: number; online: number; hashrateTHs: number; powerW: number };
};

/** Au-dela, les puces d'un mineur demandent un geste (lib/chip-health). */
const ERROR_ALERT_PCT = 10;

export default function AmbiancePage() {
  const t = useT();
  const { data } = useSmartPolling<Fleet>(
    async () => {
      const res = await fetch('/api/miner/fleet');
      if (!res.ok) throw new Error('Flotte indisponible');
      return res.json();
    },
    { intervalMs: 15_000, cacheKey: 'fleet' },
  );
  const [clock, setClock] = useState('');
  useEffect(() => {
    const tick = () => setClock(new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }));
    tick();
    const timer = setInterval(tick, 15_000);
    return () => clearInterval(timer);
  }, []);

  const fleet = data?.fleet ?? [];
  const names = distinctNames(fleet);
  const online = fleet.filter((m) => m.online);
  const hottest = online.reduce<Miner | null>((best, m) => ((m.latest?.tempAvg ?? 0) > (best?.latest?.tempAvg ?? 0) ? m : best), null);
  const down = fleet.length - online.length;

  const cell: React.CSSProperties = { padding: 'clamp(16px, 3vw, 40px)', borderRight: '1px solid var(--border-1)', flex: '1 1 220px', minWidth: 0 };
  const label: React.CSSProperties = { fontSize: 'clamp(12px, 1.2vw, 16px)', fontWeight: 600, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--muted)' };
  const big: React.CSSProperties = { fontFamily: 'var(--font-jb-mono), ui-monospace, monospace', fontWeight: 600, letterSpacing: '-0.03em', lineHeight: 1, color: 'var(--text-strong)', fontVariantNumeric: 'tabular-nums' };
  const unit: React.CSSProperties = { fontSize: '0.3em', color: 'var(--muted)', marginLeft: '0.25em', letterSpacing: 0 };

  return (
    <>
      <Head><title>{t('Ambiance · FindMyMiners', 'Ambient · FindMyMiners')}</title></Head>
      <main className="fmm-root" style={{ minHeight: '100vh', display: 'flex', flexDirection: 'column', background: 'var(--background)', color: 'var(--foreground)', fontFamily: 'var(--font-inter), system-ui, sans-serif' }}>
        <header style={{ display: 'flex', alignItems: 'center', gap: 16, padding: '14px clamp(16px, 3vw, 40px)', borderBottom: '1px solid var(--border-1)', background: 'var(--background-elevated)' }}>
          <Link href="/dashboard" className="focus-ring" style={{ fontWeight: 700, color: 'var(--text-strong)', textDecoration: 'none', fontSize: 18 }}>FindMyMiners</Link>
          <span style={{ color: 'var(--muted)', flex: '1 1 auto' }}>
            {down > 0
              ? t(`${down} mineur${down > 1 ? 's' : ''} hors ligne`, `${down} miner${down > 1 ? 's' : ''} offline`)
              : fleet.length ? t('Toute la flotte tourne', 'The whole fleet is running') : ''}
          </span>
          <span style={{ ...big, fontSize: 22 }}>{clock}</span>
        </header>

        <section aria-label={t('Chiffres clés', 'Key figures')} style={{ display: 'flex', flexWrap: 'wrap', borderBottom: '1px solid var(--border-1)', background: 'var(--background-elevated)' }}>
          <div style={{ ...cell, flex: '2 1 360px' }}>
            <div style={label}>{t('Hashrate de la flotte', 'Fleet hashrate')}</div>
            <div style={{ ...big, fontSize: 'clamp(64px, 16vw, 240px)', marginTop: 8 }}>
              {data ? num(data.totals.hashrateTHs, 2) : '—'}<span style={unit}>TH/s</span>
            </div>
          </div>
          <div style={cell}>
            <div style={label}>{t('En ligne', 'Online')}</div>
            <div style={{ ...big, fontSize: 'clamp(40px, 8vw, 120px)', marginTop: 8 }}>
              {data ? data.totals.online : '—'}<span style={unit}>/ {data ? data.totals.miners : '—'}</span>
            </div>
          </div>
          <div style={cell}>
            <div style={label}>{t('Consommation', 'Power')}</div>
            <div style={{ ...big, fontSize: 'clamp(40px, 8vw, 120px)', marginTop: 8 }}>
              {data ? Math.round(data.totals.powerW) : '—'}<span style={unit}>W</span>
            </div>
          </div>
          <div style={{ ...cell, borderRight: 0 }}>
            <div style={label}>{t('Plus chaud', 'Hottest')}</div>
            <div style={{ ...big, fontSize: 'clamp(40px, 8vw, 120px)', marginTop: 8 }}>
              {hottest?.latest?.tempAvg ? Math.round(hottest.latest.tempAvg) : '—'}<span style={unit}>°C</span>
            </div>
            {hottest && <div style={{ marginTop: 8, color: 'var(--muted)' }}>{names.get(hottest.id) ?? hottest.name}</div>}
          </div>
        </section>

        <section aria-label={t('Mineurs', 'Miners')} style={{ flex: '1 1 auto', display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(220px, 1fr))', gap: 12, padding: 'clamp(16px, 3vw, 40px)', alignContent: 'start' }}>
          {fleet.map((m) => {
            const errors = m.online ? m.chips?.errorRatePct ?? 0 : 0;
            const state = !m.online ? 'down' : errors >= ERROR_ALERT_PCT ? 'warn' : 'ok';
            return (
              <div key={m.id} style={{ border: `1px solid ${state === 'down' ? 'var(--text-strong)' : 'var(--border-1)'}`, borderRadius: 4, padding: 14, background: 'var(--background-elevated)' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span aria-hidden="true" style={{ width: 10, height: 10, flex: '0 0 auto', background: state === 'ok' ? 'var(--success)' : state === 'warn' ? 'var(--warning)' : 'transparent', border: state === 'down' ? '2px solid var(--text-strong)' : 0, boxSizing: 'border-box' }} />
                  <span style={{ fontWeight: 600, color: 'var(--text-strong)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{names.get(m.id) ?? m.name}</span>
                </div>
                <div style={{ ...big, fontSize: 28, marginTop: 10, color: m.online ? 'var(--text-strong)' : 'var(--muted-3)' }}>
                  {m.online ? num((m.latest?.hashrateTHs ?? 0), 2) : '—'}<span style={{ ...unit, fontSize: 13 }}>TH/s</span>
                </div>
                <div style={{ marginTop: 6, fontSize: 13, color: 'var(--muted)' }}>
                  {state === 'down'
                    ? t('hors ligne', 'offline')
                    : state === 'warn'
                      ? t(`${num(errors, 0)} % d’erreurs de puce`, `${num(errors, 0)}% chip errors`)
                      : `${m.latest?.tempAvg ? Math.round(m.latest.tempAvg) : '—'} °C · ${m.latest?.powerW ? Math.round(m.latest.powerW) : '—'} W`}
                </div>
              </div>
            );
          })}
        </section>
      </main>
    </>
  );
}
