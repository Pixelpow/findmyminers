import { useRouter } from 'next/router';
import Link from 'next/link';
import { useState, useEffect } from 'react';
import {
  LayoutGrid,
  Droplet,
  Radar,
  Settings,
  Menu,
  LogOut,
  X,
  Pickaxe,
  Gauge,
  Bell,
  CalendarClock,
  Twitter,
  Github,
  ShoppingCart,
} from 'lucide-react';
import { buildFleetRecommendations, type AdvisorFleetMiner } from '@/lib/advisor';
import { setPollCache, onConfigChanged } from '@/lib/use-smart-polling';
import { useLang } from '@/lib/i18n';
import { motion } from 'framer-motion';

type NavItem = {
  label: string;
  labelEn: string;
  href: string;
  icon: React.ComponentType<{ className?: string; style?: React.CSSProperties }>;
  /** Autres routes qui allument cette entrée (pages sœurs réunies sous un onglet). */
  alsoActive?: string[];
  /** Petite phrase affichée au survol : ce qu'on trouve derrière l'entrée. */
  hint: string;
  hintEn: string;
  badge?: 'alerts';
};

/**
 * Menu plat, dans l'ordre où l'on s'en sert : voir la flotte, y ajouter des
 * machines, les régler, les automatiser, puis comprendre ce qui s'est passé.
 * Alertes et Analyse partagent une entrée et se séparent en onglets.
 */
const NAV_ITEMS: NavItem[] = [
  { label: 'Tableau de bord', labelEn: 'Dashboard', href: '/dashboard', icon: LayoutGrid,
    hint: 'L’état de toute la flotte en un coup d’œil', hintEn: 'Your whole fleet at a glance' },
  { label: 'Ajouter des mineurs', labelEn: 'Add miners', href: '/discover', icon: Radar,
    hint: 'Scanner le réseau ou ajouter une IP', hintEn: 'Scan the network or add an IP' },
  { label: 'Overclock', labelEn: 'Overclock', href: '/overclock', icon: Gauge,
    hint: 'Plus de hashrate ou moins de conso', hintEn: 'More hashrate or less power' },
  { label: 'Pools', labelEn: 'Pools', href: '/pools', icon: Droplet,
    hint: 'Où tes mineurs envoient leur travail', hintEn: 'Where your miners send their work' },
  { label: 'Automatisation', labelEn: 'Automation', href: '/automation', icon: CalendarClock,
    hint: 'Veille, redémarrage auto, plannings', hintEn: 'Idle, auto-reboot, schedules' },
  { label: 'Alertes & Analyse', labelEn: 'Alerts & Analysis', href: '/alerts', icon: Bell, alsoActive: ['/advisor', '/records'], badge: 'alerts',
    hint: 'Ce qui s’est passé et ce qu’il faut faire', hintEn: 'What happened and what to do' },
];

/** Titres du header par préfixe de route : [FR, EN]. */
const PAGE_TITLES: Record<string, [string, string]> = {
  dashboard: ['Tableau de bord', 'Dashboard'],
  miners: ['Mineur', 'Miner'],
  overclock: ['Overclock', 'Overclock'],
  advisor: ['Alertes & Analyse', 'Alerts & Analysis'],
  pools: ['Pools', 'Pools'],
  records: ['Alertes & Analyse', 'Alerts & Analysis'],
  alerts: ['Alertes & Analyse', 'Alerts & Analysis'],
  settings: ['Paramètres', 'Settings'],
  discover: ['Ajouter des mineurs', 'Add miners'],
  automation: ['Automatisation', 'Automation'],
};

type AuthUser = { name: string; email: string } | null;
type Org = { id: string; name: string; slug: string };
type AlertBadgeEvent = { ts: number };
type FleetSummary = {
  totals?: { miners?: number; online?: number; offline?: number };
  miners?: AdvisorFleetMiner[];
};
type ProfitPayload = {
  totals?: { dailyNetEur?: number; monthlyNetEur?: number; dailyElecCostEur?: number; dailyGrossEur?: number };
  crypto?: { btcPriceEur?: number; btcPriceUsd?: number; difficulty?: number };
  config?: { elecCostEurKwh?: number; poolFeePct?: number; showProfitability?: boolean };
};

const fmtEur0 = (n?: number) =>
  n === undefined || Number.isNaN(n) ? '—' : `€${n.toLocaleString(undefined, { maximumFractionDigits: 0 })}`;

const fmtDifficulty = (n?: number) => {
  if (!n) return '—';
  if (n >= 1e12) return `${(n / 1e12).toFixed(1)}T`;
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)}G`;
  return n.toLocaleString();
};

export default function Layout({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const { t, lang } = useLang();
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [authUser, setAuthUser] = useState<AuthUser>(null);
  const [organizations, setOrganizations] = useState<Org[]>([]);
  const [activeOrgId, setActiveOrgId] = useState('');
  const [orgName, setOrgName] = useState('FindMyMiners');
  const [badges, setBadges] = useState<Record<string, number>>({});
  const [backendDown, setBackendDown] = useState(false);
  const [profit, setProfit] = useState<ProfitPayload | null>(null);
  const [clock, setClock] = useState('');

  // Auth / org context
  useEffect(() => {
    (async () => {
      try {
        const res = await fetch('/api/auth/me');
        if (!res.ok) return;
        const payload = await res.json();
        setAuthUser(payload.user || null);
        setOrganizations(payload.organizations || []);
        const activeOrg = payload.organization || payload.organizations?.[0];
        setActiveOrgId(activeOrg?.id || '');
        setOrgName(activeOrg?.name || 'FindMyMiners');
      } catch { /* unauthenticated */ }
    })();
  }, []);

  // Sidebar badges + backend reachability
  useEffect(() => {
    let cancelled = false;
    const fetchBadges = async () => {
      try {
        const [fleetRes, alertsRes] = await Promise.all([
          fetch('/api/miner/fleet').catch(() => null),
          fetch('/api/alerts/history?limit=50').catch(() => null),
        ]);
        const nextBadges: Record<string, number> = {};
        if (fleetRes?.ok) {
          const fleet = await fleetRes.json() as FleetSummary;
          // Seed the shared cache so the first visit to Dashboard / Rig
          // Management renders instantly instead of waiting for a full poll.
          setPollCache('fleet', fleet);
          try {
            const recs = buildFleetRecommendations(fleet.miners || [], fleet.totals?.miners || 0);
            nextBadges.criticalAdvice = recs.filter((r) => r.severity === 'critical').length;
          } catch { /* ignore */ }
        }
        if (alertsRes?.ok) {
          const alerts = await alertsRes.json();
          const oneHourAgo = Date.now() - 3600_000;
          const recent = ((alerts.events || []) as AlertBadgeEvent[]).filter((event) => event.ts > oneHourAgo);
          nextBadges.recentAlerts = recent.length;
        }
        if (!cancelled) {
          setBadges(nextBadges);
          // Both fetches rejecting at network level means the backend is gone
          // (the PWA service worker keeps serving the cached shell regardless).
          setBackendDown(!fleetRes && !alertsRes);
        }
      } catch { /* ignore */ }
    };

    fetchBadges();
    const interval = setInterval(fetchBadges, 60_000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, []);

  // Economics strip data
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const res = await fetch('/api/miner/profitability');
        if (!res.ok) return;
        const json = await res.json();
        setPollCache('profitability', json);
        if (!cancelled) setProfit(json);
      } catch { /* ignore */ }
    };
    void load();
    const t = setInterval(load, 60_000);
    // Un reglage qui vient d'etre enregistre ne doit pas attendre le prochain
    // tour de boucle pour apparaitre.
    const unsubscribe = onConfigChanged(() => void load());
    return () => { cancelled = true; clearInterval(t); unsubscribe(); };
  }, []);

  // Heure locale, à la minute : une horloge UTC qui défile à la seconde ne
  // parle à personne chez soi. Côté client seulement, pour que le rendu
  // serveur corresponde.
  useEffect(() => {
    const tick = () => setClock(new Date().toLocaleTimeString(lang === 'fr' ? 'fr-FR' : 'en-GB', { hour: '2-digit', minute: '2-digit' }));
    tick();
    const t = setInterval(tick, 10_000);
    return () => clearInterval(t);
  }, [lang]);

  // Close the mobile drawer on navigation
  useEffect(() => {
    setMobileNavOpen(false);
  }, [router.asPath]);

  useEffect(() => {
    if (!mobileNavOpen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = previousOverflow; };
  }, [mobileNavOpen]);

  const logout = async () => {
    try { await fetch('/api/auth/logout', { method: 'POST' }); }
    finally {
      setAuthUser(null);
      router.push('/');
    }
  };

  const switchOrg = async (orgId: string) => {
    try {
      const res = await fetch('/api/org/switch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orgId }),
      });
      if (!res.ok) return;
      const payload = await res.json();
      setActiveOrgId(payload.organization?.id || orgId);
      setOrgName(payload.organization?.name || orgName);
      router.reload();
    } catch { /* ignore */ }
  };

  // Aide des raccourcis, ouverte par la touche « ? » (voir _app.tsx).
  useEffect(() => {
    const open = () => setShortcutsOpen(true);
    window.addEventListener('app:shortcuts', open);
    return () => window.removeEventListener('app:shortcuts', open);
  }, []);

  const isItemActive = (item: NavItem) =>
    [item.href, ...(item.alsoActive || [])].some((path) => router.pathname === path || router.pathname.startsWith(path + '/'));

  // Une seule pastille pour l'entrée Alertes & Analyse : événements de la
  // dernière heure et recommandations critiques, ce qui demande un coup d'œil.
  const alertsBadge = (badges.recentAlerts || 0) + (badges.criticalAdvice || 0);

  const firstSegment = router.asPath.split('?')[0].split('/').filter(Boolean)[0] || 'dashboard';
  const titlePair = PAGE_TITLES[firstSegment];
  const pageTitle = titlePair ? t(titlePair[0], titlePair[1]) : firstSegment.charAt(0).toUpperCase() + firstSegment.slice(1);

  const crypto = profit?.crypto;
  const profitConfig = profit?.config;
  const totals = profit?.totals;
  const showProfit = profit?.config?.showProfitability ?? false;

  return (
    <div className="font-sans antialiased flex min-h-[100dvh] relative overflow-x-hidden bg-obsidian-950 text-slate-300">

      {/* Ambient Background Orbs */}
      <div className="fixed inset-0 pointer-events-none z-[-1] overflow-hidden">
        <div className="absolute top-[-10%] right-[-5%] w-[800px] h-[800px] rounded-full bg-btc-500/5 blur-[150px]" />
        <div className="absolute bottom-[-20%] left-[-10%] w-[600px] h-[600px] rounded-full bg-blue-500/[0.03] blur-[120px]" />
      </div>

      {/* Mobile overlay */}
      {mobileNavOpen && (
        <button
          type="button"
          aria-label="Fermer la navigation"
          className="fixed inset-0 z-30 bg-obsidian-950/60 backdrop-blur-sm lg:hidden"
          onClick={() => setMobileNavOpen(false)}
        />
      )}

      {/* Persistent Left Sidebar */}
      <aside className={`w-64 fixed flex flex-col left-0 top-0 bottom-0 bg-obsidian-900 border-r border-white/5 z-40 transition-transform ${mobileNavOpen ? 'translate-x-0' : '-translate-x-full'} lg:translate-x-0`}>
        <div className="h-[72px] flex items-center px-6 border-b border-white/5 shrink-0">
          {/* Logo animé : pioche de mineur, glow pulsant + reflet balayant */}
          <div className="logo-mark w-9 h-9 rounded-lg relative overflow-hidden bg-obsidian-950 border border-btc-500/30 flex items-center justify-center shadow-[inset_0_1px_1px_rgba(255,255,255,0.1)] shrink-0">
            <div className="logo-sheen" />
            <Pickaxe className="logo-cube w-[20px] h-[20px] text-btc-500" strokeWidth={2.2} aria-label="FindMyMiners" />
          </div>
          <div className="ml-3 min-w-0 flex-1">
            <div className="font-bold text-[15px] leading-tight tracking-tight truncate">
              <span className="text-slate-100">FindMy</span><span className="text-btc-500 glow-btc">Miners</span>
            </div>
          </div>
          <button
            type="button"
            className="lg:hidden p-1.5 text-slate-500 hover:text-white rounded"
            onClick={() => setMobileNavOpen(false)}
            aria-label="Fermer le menu"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <nav className="flex-1 px-4 py-6 overflow-y-auto space-y-1" aria-label={t('Navigation principale', 'Main navigation')}>
          {NAV_ITEMS.map((item, index) => {
            const active = isItemActive(item);
            const badgeCount = item.badge === 'alerts' ? alertsBadge : 0;
            return (
              <Link
                key={item.href}
                href={item.href}
                title={`${t(item.hint, item.hintEn)} · ${index + 1}`}
                aria-current={active ? 'page' : undefined}
                className={`nav-item focus-ring flex items-center gap-3 px-3 py-2.5 rounded-lg relative group transition-colors ${
                  active ? 'text-slate-100' : 'text-slate-400 hover:text-slate-100 hover:bg-white/[0.03]'
                }`}
              >
                {active && (
                  <motion.span
                    layoutId="nav-active"
                    className="absolute inset-0 rounded-lg bg-white/[0.05] border border-white/[0.04]"
                    transition={{ type: 'spring', stiffness: 500, damping: 40 }}
                  >
                    <span className="absolute inset-y-1.5 left-0 w-[3px] rounded-r-full bg-btc-500" />
                  </motion.span>
                )}
                <item.icon className={`relative w-[18px] h-[18px] transition-transform group-hover:scale-110 ${active ? 'text-btc-500' : ''}`} />
                <span className="relative text-sm font-medium">{t(item.label, item.labelEn)}</span>
                {badgeCount > 0 && (
                  <span className="relative ml-auto flex h-5 min-w-5 px-1 items-center justify-center rounded-full text-[10px] font-bold bg-rose-500/15 text-rose-400">
                    {badgeCount}
                  </span>
                )}
              </Link>
            );
          })}
        </nav>

        <div className="px-4 py-6 border-t border-white/5 space-y-1">
          {organizations.length > 1 && (
            <select
              value={activeOrgId}
              onChange={(event) => void switchOrg(event.target.value)}
              className="focus-ring w-full mb-2 bg-obsidian-950 border border-white/10 rounded-md py-1.5 px-2 text-xs text-slate-300"
            >
              {organizations.map((org) => (
                <option key={org.id} value={org.id} style={{ background: '#0a0a0c' }}>
                  {org.name}
                </option>
              ))}
            </select>
          )}
          <Link
            href="/settings"
            aria-current={router.pathname === '/settings' ? 'page' : undefined}
            className={`focus-ring flex items-center gap-3 px-3 py-2 rounded-lg transition-colors ${
              router.pathname === '/settings' ? 'text-slate-100 bg-white/[0.05]' : 'text-slate-500 hover:text-slate-300'
            }`}
          >
            <Settings className={`w-[18px] h-[18px] ${router.pathname === '/settings' ? 'text-btc-500' : ''}`} />
            <span className="text-sm">{t('Paramètres', 'Settings')}</span>
          </Link>
          {authUser && (
            <button
              type="button"
              onClick={logout}
              className="focus-ring w-full flex items-center gap-3 px-3 py-2 rounded-lg text-slate-500 hover:text-slate-300 transition-colors"
            >
              <LogOut className="w-[18px] h-[18px]" />
              <span className="text-sm">{t('Déconnexion', 'Log out')}</span>
            </button>
          )}
          {/* Méta : liens discrets, séparés par un filet */}
          <div className="mt-2 pt-3 px-1 border-t border-white/5 space-y-2 text-[10px] text-slate-600">
            <div className="flex items-center gap-3">
              <a
                href="https://github.com/Pixelpow/findmyminers"
                target="_blank"
                rel="noopener noreferrer"
                className="focus-ring hover:text-slate-200 transition-colors"
                title="GitHub"
              >
                <Github className="w-[14px] h-[14px]" />
              </a>
              <a
                href="https://x.com/pixel_pow"
                target="_blank"
                rel="noopener noreferrer"
                className="focus-ring inline-flex items-center gap-1 hover:text-btc-500 transition-colors"
                title="Pixel sur X"
              >
                <Twitter className="w-3 h-3" />
                {t('par Pixel', 'by Pixel')}
              </a>
            </div>
            <a
              href="https://mineshop.eu/?wpam_id=35"
              target="_blank"
              rel="noopener noreferrer"
              className="focus-ring inline-flex items-center gap-1 hover:text-btc-500 transition-colors"
              title="MineShop"
            >
              <ShoppingCart className="w-3 h-3" />
              {t('Besoin d’un mineur ?', 'Need a miner?')}
            </a>
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <main className="flex-1 lg:ml-64 flex flex-col min-w-0 w-full transition-all">

        {/* Header & Economics Strip */}
        <header className="flex flex-col sticky top-0 z-30 bg-obsidian-950/80 backdrop-blur-xl border-b border-white/5">
          {/* Top Bar */}
          <div className="h-[72px] flex items-center justify-between px-4 sm:px-6 lg:px-8">
            <div className="flex items-center gap-4">
              <button
                type="button"
                className="focus-ring lg:hidden p-2 text-slate-400 hover:text-white rounded-lg"
                aria-label="Ouvrir le menu"
                onClick={() => setMobileNavOpen(true)}
              >
                <Menu className="w-5 h-5" />
              </button>
              <div>
                <h1 className="text-xl md:text-2xl text-slate-100 font-semibold tracking-tight">
                  {pageTitle}
                  <span className="text-sm font-normal text-slate-500 ml-3 hidden sm:inline-block">{orgName}</span>
                </h1>
              </div>
            </div>
            <div className="flex items-center gap-5">
              {/* Seul l'état anormal s'affiche : un bandeau qui répète « tout va bien »
                  en permanence n'apprend rien et occupe la place. */}
              {backendDown && (
                <div className="hidden md:flex items-center gap-2 px-3 py-1.5 rounded-md bg-rose-500/10 border border-rose-500/20">
                  <div className="w-2 h-2 rounded-full bg-rose-500 dot-glow-rose" />
                  <span className="text-[11px] font-mono font-medium text-rose-400 tracking-wide">{t('SERVEUR HORS LIGNE', 'SERVER OFFLINE')}</span>
                </div>
              )}
              <span className="font-mono text-sm text-slate-400" title={t('Heure locale', 'Local time')}>{clock || '··:··'}</span>
            </div>
          </div>

          {/* Slim Economics Row */}
          <div className="py-2.5 px-4 sm:px-6 lg:px-8 border-t border-white/5 bg-white/[0.01] overflow-x-auto">
            <div className="flex items-center space-x-8 text-[13px] whitespace-nowrap min-w-max">
              <div className="flex items-baseline gap-2">
                <span className="text-slate-500 uppercase text-[10px] tracking-wider font-semibold">{t('Prix BTC', 'BTC price')}</span>
                <span className="font-mono text-slate-200">
                  {fmtEur0(crypto?.btcPriceEur)}{' '}
                  {crypto?.btcPriceUsd !== undefined && (
                    <span className="text-slate-500">${crypto.btcPriceUsd.toLocaleString(undefined, { maximumFractionDigits: 0 })}</span>
                  )}
                </span>
              </div>
              <div className="w-px h-4 bg-white/10" />
              <div className="flex items-baseline gap-2">
                <span className="text-slate-500 uppercase text-[10px] tracking-wider font-semibold">{t('Difficulté', 'Difficulty')}</span>
                <span className="font-mono text-slate-200">{fmtDifficulty(crypto?.difficulty)}</span>
              </div>
              {showProfit && (
                <>
                  <div className="w-px h-4 bg-white/10" />
                  <div className="flex items-baseline gap-2">
                    <span className="text-slate-500 uppercase text-[10px] tracking-wider font-semibold">{t('Est. flotte/jour', 'Est. fleet/day')}</span>
                    <span className="font-mono text-emerald-400">{fmtEur0(totals?.dailyNetEur)}</span>
                  </div>
                  <div className="w-px h-4 bg-white/10" />
                  <div className="flex items-baseline gap-2">
                    <span className="text-slate-500 uppercase text-[10px] tracking-wider font-semibold">{t('Est. flotte/mois', 'Est. fleet/month')}</span>
                    <span className="font-mono text-emerald-400">{fmtEur0(totals?.monthlyNetEur)}</span>
                  </div>
                  <div className="w-px h-4 bg-white/10" />
                  <div className="flex items-baseline gap-2">
                    <span className="text-slate-500 uppercase text-[10px] tracking-wider font-semibold">{t('Élec moy.', 'Avg. power')}</span>
                    <span className="font-mono text-slate-200">
                      {profitConfig?.elecCostEurKwh !== undefined ? `€${profitConfig.elecCostEurKwh.toFixed(3)}/kWh` : '—'}
                    </span>
                  </div>
                  <div className="w-px h-4 bg-white/10" />
                  <div className="flex items-baseline gap-2">
                    <span className="text-slate-500 uppercase text-[10px] tracking-wider font-semibold">{t('Frais pool moy.', 'Avg. pool fee')}</span>
                    <span className="font-mono text-slate-200">
                      {profitConfig?.poolFeePct !== undefined ? `${profitConfig.poolFeePct}%` : '—'}
                    </span>
                  </div>
                </>
              )}
            </div>
          </div>
        </header>

        <div className="flex-1 p-4 sm:p-6 lg:p-8 space-y-6">
          {children}
        </div>
      </main>

      {/* Aide des raccourcis clavier — touche « ? » */}
      {shortcutsOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          data-modal-overlay
          onClick={() => setShortcutsOpen(false)}
        >
          <div className="absolute inset-0 bg-obsidian-950/70 backdrop-blur-sm" />
          <div className="relative w-full max-w-sm nova-glass p-6" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-start justify-between mb-4">
              <div>
                <div className="kicker">{t('Clavier', 'Keyboard')}</div>
                <h3 className="panel-title">{t('Raccourcis', 'Shortcuts')}</h3>
              </div>
              <button
                type="button"
                onClick={() => setShortcutsOpen(false)}
                className="focus-ring p-1 text-slate-500 hover:text-slate-200"
                aria-label={t('Fermer', 'Close')}
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <dl className="space-y-2.5">
              {[
                ['1 – 6', t('Aller \u00e0 la page correspondante du menu', 'Jump to the matching menu page')],
                ['R', t('Rafra\u00eechir les donn\u00e9es de la page', 'Refresh the page data')],
                ['Ctrl / \u2318 + K', t('Aller au champ de recherche', 'Focus the search field')],
                ['Esc', t('Fermer la fen\u00eatre ouverte', 'Close the open dialog')],
                ['?', t('Afficher cette aide', 'Show this help')],
              ].map(([key, label]) => (
                <div key={key} className="flex items-center justify-between gap-4">
                  <dt className="font-mono text-[11px] text-btc-400 shrink-0">{key}</dt>
                  <dd className="text-[12px] text-slate-400 text-right">{label}</dd>
                </div>
              ))}
            </dl>
          </div>
        </div>
      )}
    </div>
  );
}
