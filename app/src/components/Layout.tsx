import { useRouter } from 'next/router';
import Link from 'next/link';
import { useState, useEffect } from 'react';
import {
  LayoutGrid,
  Droplet,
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
  Thermometer,
  Plus,
  Sun,
  Moon,
  SunMoon,
} from 'lucide-react';
import { useTheme } from '@/lib/theme';
import UpdateBanner from '@/components/UpdateBanner';
import { buildFleetRecommendations, type AdvisorFleetMiner } from '@/lib/advisor';
import { setPollCache, onConfigChanged } from '@/lib/use-smart-polling';
import { useLang } from '@/lib/i18n';
import { useDialog } from '@/components/ui';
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
  /** Libellé court du menu en haut (thème Observatoire), où la place compte. */
  short?: string;
  shortEn?: string;
};

/**
 * Menu plat, dans l'ordre où l'on s'en sert : voir la flotte, la régler,
 * l'automatiser, puis comprendre ce qui s'est passé. Suivi réunit alertes,
 * conseils et records en onglets. Ajouter un mineur sert rarement : c'est un
 * bouton à part, à droite, près des Paramètres (ADD_MINERS).
 */
const NAV_ITEMS: NavItem[] = [
  { label: 'Tableau de bord', labelEn: 'Dashboard', href: '/dashboard', icon: LayoutGrid,
    hint: 'L’état de toute la flotte en un coup d’œil', hintEn: 'Your whole fleet at a glance' },
  { label: 'Températures', labelEn: 'Temperatures', href: '/temperatures', icon: Thermometer,
    hint: 'La chaleur de chaque mineur, tranche par tranche', hintEn: 'Each miner’s heat, slice by slice' },
  { label: 'Réglages', labelEn: 'Tuning', href: '/overclock', icon: Gauge,
    hint: 'Plus de hashrate ou moins de conso', hintEn: 'More hashrate or less power' },
  { label: 'Pools', labelEn: 'Pools', href: '/pools', icon: Droplet,
    hint: 'Où tes mineurs envoient leur travail', hintEn: 'Where your miners send their work' },
  { label: 'Automatisation', labelEn: 'Automation', href: '/automation', icon: CalendarClock,
    hint: 'Veille, redémarrage auto, plannings', hintEn: 'Idle, auto-reboot, schedules' },
  { label: 'Journal', labelEn: 'Journal', href: '/alerts', icon: Bell, alsoActive: ['/advisor', '/records'], badge: 'alerts',
    hint: 'Alertes, conseils et records : ce qui s’est passé et quoi faire', hintEn: 'Alerts, advice and records: what happened and what to do' },
];

/** Bouton « + Ajouter », hors de la liste, juste avant les Paramètres. */
const ADD_MINERS = {
  href: '/discover',
  label: 'Ajouter des mineurs', labelEn: 'Add miners',
  short: 'Ajouter', shortEn: 'Add',
  hint: 'Scanner le réseau ou ajouter une IP', hintEn: 'Scan the network or add an IP',
};

/** Titres du header par préfixe de route : [FR, EN]. */
const PAGE_TITLES: Record<string, [string, string]> = {
  dashboard: ['Tableau de bord', 'Dashboard'],
  temperatures: ['Températures', 'Temperatures'],
  miners: ['Mineur', 'Miner'],
  overclock: ['Réglages', 'Tuning'],
  advisor: ['Journal', 'Journal'],
  pools: ['Pools', 'Pools'],
  records: ['Journal', 'Journal'],
  alerts: ['Journal', 'Journal'],
  settings: ['Paramètres', 'Settings'],
  discover: ['Ajouter des mineurs', 'Add miners'],
  automation: ['Automatisation', 'Automation'],
};

type AuthUser = { name: string; email: string } | null;
type Org = { id: string; name: string; slug: string };
type FleetSummary = {
  totals?: { miners?: number; online?: number; offline?: number };
  fleet?: AdvisorFleetMiner[];
};
type ProfitPayload = {
  totals?: { dailyNetEur?: number; monthlyNetEur?: number; dailyElecCostEur?: number; dailyGrossEur?: number };
  crypto?: { btcPriceEur?: number; btcPriceUsd?: number; difficulty?: number };
  config?: { elecCostEurKwh?: number; poolFeePct?: number; showProfitability?: boolean };
};

/**
 * La marque : un F trace comme une regle graduee, dont le trait du haut
 * s'acheve sur un bloc. Le bloc clignote doucement (voir .brand-block).
 */
function BrandMark({ size = 24 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 28 28" className="brand-mark shrink-0" aria-hidden="true">
      <rect x="1" y="1" width="26" height="26" rx="5" fill="var(--text-strong)" />
      <path d="M8.5 21.5V7.5H15M8.5 14.5H13" fill="none" stroke="var(--background-elevated)" strokeWidth="2.6" strokeLinecap="square" />
      <rect className="brand-block" x="17" y="5" width="5.5" height="5.5" fill="var(--accent-mark, var(--accent))" />
    </svg>
  );
}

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
  const { theme, setTheme, auto: themeAuto, setAuto: setThemeAuto } = useTheme();
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const shortcutsDialog = useDialog<HTMLDivElement>(shortcutsOpen);
  const [authUser, setAuthUser] = useState<AuthUser>(null);
  const [organizations, setOrganizations] = useState<Org[]>([]);
  const [activeOrgId, setActiveOrgId] = useState('');
  const [orgName, setOrgName] = useState('FindMyMiners');
  const [badges, setBadges] = useState<Record<string, number>>({});
  // Vrai après la première réponse de la flotte : avant, « Aucune alerte »
  // s'affichait en vert sans rien savoir.
  const [badgesKnown, setBadgesKnown] = useState(false);
  const [backendDown, setBackendDown] = useState(false);
  const [profit, setProfit] = useState<ProfitPayload | null>(null);
  const [clock, setClock] = useState('');

  // Auth / org context
  useEffect(() => {
    (async () => {
      try {
        const res = await fetch('/api/auth/me');
        if (res.status === 401) {
          void router.replace('/login');
          return;
        }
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
        const fleetRes = await fetch('/api/miner/fleet').catch(() => null);
        const nextBadges: Record<string, number> = {};
        if (fleetRes?.ok) {
          const fleet = await fleetRes.json() as FleetSummary;
          // Seed the shared cache so the first visit to Dashboard / Rig
          // Management renders instantly instead of waiting for a full poll.
          setPollCache('fleet', fleet);
          try {
            // L'API range les mineurs sous `fleet` : lire `miners` donnait une
            // liste vide, et aucun conseil critique n'etait jamais compte.
            const recs = buildFleetRecommendations(fleet.fleet || [], fleet.totals?.miners || 0);
            // Meme compte que « Alertes actives » du tableau de bord : un
            // chiffre different ici et la-bas, et on ne sait plus lequel croire.
            nextBadges.activeAlerts = Math.max(0, fleet.totals?.offline || 0)
              + recs.filter((r) => r.severity === 'critical' || r.severity === 'warning').length;
          } catch { /* ignore */ }
        }
        if (!cancelled) {
          // Une reponse en erreur ne dit rien des alertes : on garde les
          // derniers chiffres plutot qu'un « Aucune alerte » en vert.
          if (!fleetRes || fleetRes.ok) setBadges(nextBadges);
          if (fleetRes?.ok) setBadgesKnown(true);
          // A fetch rejected at network level means the backend is gone
          // (the PWA service worker keeps serving the cached shell regardless).
          setBackendDown(!fleetRes);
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

  // Le tiroir se ferme des qu'une navigation commence (abonnement au
  // routeur, plutot qu'un setState a chaque changement d'adresse).
  useEffect(() => {
    const close = () => setMobileNavOpen(false);
    router.events.on('routeChangeStart', close);
    return () => router.events.off('routeChangeStart', close);
  }, [router.events]);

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

  const addActive = router.pathname === ADD_MINERS.href;
  const alertsBadge = badges.activeAlerts || 0;

  const firstSegment = router.asPath.split('?')[0].split('/').filter(Boolean)[0] || 'dashboard';
  const titlePair = PAGE_TITLES[firstSegment];
  const pageTitle = titlePair ? t(titlePair[0], titlePair[1]) : firstSegment.charAt(0).toUpperCase() + firstSegment.slice(1);

  const crypto = profit?.crypto;
  const profitConfig = profit?.config;
  const totals = profit?.totals;
  const showProfit = profit?.config?.showProfitability ?? false;

  return (
    <div className="font-sans antialiased flex min-h-[100dvh] relative overflow-x-clip bg-obsidian-950 text-slate-300">

      {/* Ambient Background Orbs */}
      <div className="ambient-orbs fixed inset-0 pointer-events-none z-[-1] overflow-hidden">
        <div className="absolute top-[-10%] right-[-5%] w-[800px] h-[800px] rounded-full bg-btc-500/5 blur-[150px]" />
        <div className="absolute bottom-[-20%] left-[-10%] w-[600px] h-[600px] rounded-full bg-blue-500/[0.03] blur-[120px]" />
      </div>

      {/* Mobile overlay */}
      {mobileNavOpen && (
        <button
          type="button"
          aria-label="Fermer la navigation"
          className="shell-overlay fixed inset-0 z-30 bg-obsidian-950/60 backdrop-blur-sm lg:hidden fade-in"
          onClick={() => setMobileNavOpen(false)}
        />
      )}

      {/* Persistent Left Sidebar */}
      <aside className={`shell-sidebar w-64 fixed flex flex-col left-0 top-0 bottom-0 bg-obsidian-900 border-r border-white/5 z-40 transition-transform duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] ${mobileNavOpen ? 'shell-open translate-x-0' : '-translate-x-full'} lg:translate-x-0`}>
        <div className="h-[72px] flex items-center px-6 border-b border-white/5 shrink-0">
          {/* Themes Releve : la marque remplace la pioche (bascule en CSS). */}
          <span className="brand-only"><BrandMark size={32} /></span>
          {/* Logo animé : pioche de mineur, glow pulsant + reflet balayant */}
          <div className="logo-mark w-9 h-9 rounded-lg relative overflow-hidden bg-obsidian-950 border border-btc-500/30 flex items-center justify-center shadow-[inset_0_1px_1px_color-mix(in srgb, var(--ink) 10%, transparent)] shrink-0">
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
            className="shell-drawer-close lg:hidden p-1.5 text-slate-500 hover:text-white rounded"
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
                    className="nav-active-bg absolute inset-0 rounded-lg bg-white/[0.05] border border-white/[0.04]"
                    transition={{ type: 'spring', stiffness: 500, damping: 40 }}
                  >
                    <span className="nav-active-bar absolute inset-y-1.5 left-0 w-[3px] rounded-r-full bg-btc-500" />
                  </motion.span>
                )}
                <item.icon className={`relative w-[18px] h-[18px] transition-transform group-hover:scale-110 ${active ? 'text-btc-500' : ''}`} />
                <span className="relative text-sm font-medium">{t(item.label, item.labelEn)}</span>
                {badgeCount > 0 && (
                  <span className="relative ml-auto flex h-5 min-w-5 px-1 items-center justify-center rounded-full text-[11px] font-bold bg-rose-500/15 text-rose-400">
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
                <option key={org.id} value={org.id} style={{ background: 'var(--background-elevated)' }}>
                  {org.name}
                </option>
              ))}
            </select>
          )}
          <Link
            href={ADD_MINERS.href}
            title={`${t(ADD_MINERS.hint, ADD_MINERS.hintEn)} · ${NAV_ITEMS.length + 1}`}
            aria-current={addActive ? 'page' : undefined}
            className={`focus-ring flex items-center gap-3 px-3 py-2 rounded-lg transition-colors ${
              addActive ? 'text-slate-100 bg-white/[0.05]' : 'text-slate-500 hover:text-slate-300'
            }`}
          >
            <Plus className={`w-[18px] h-[18px] ${addActive ? 'text-btc-500' : ''}`} />
            <span className="text-sm">{t(ADD_MINERS.label, ADD_MINERS.labelEn)}</span>
          </Link>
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
          <div className="mt-2 pt-3 px-1 border-t border-white/5 space-y-2 text-[11px] text-slate-600">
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
      <main className="shell-main flex-1 lg:ml-64 flex flex-col min-w-0 w-full transition-all">

        {/* Header & Economics Strip */}
        <header className="shell-header flex flex-col sticky top-0 z-30 bg-obsidian-950/80 backdrop-blur-xl border-b border-white/5">
          {/* Observatoire : le menu en haut, comme la maquette. Sous 1280 px,
              le bouton menu ouvre le tiroir des autres thèmes. */}
          <div className="shell-topnav items-center gap-x-5 min-h-14 px-4 sm:px-6 lg:px-8 py-2">
            <button
              type="button"
              className="focus-ring xl:hidden p-2 -ml-2 text-slate-400 hover:text-white rounded-lg"
              aria-label={t('Ouvrir le menu', 'Open menu')}
              onClick={() => setMobileNavOpen(true)}
            >
              <Menu className="w-5 h-5" />
            </button>
            {/* Sur telephone, si la place manque (serveur hors ligne, libelle
                long), le nom se raccourcit plutot que de pousser l'heure hors
                de l'ecran. */}
            <Link href="/dashboard" className="focus-ring flex items-center gap-2.5 min-w-0 rounded xl:justify-self-start">
              <BrandMark size={26} />
              <span className="text-[15px] font-semibold text-slate-100 truncate">FindMyMiners</span>
            </Link>
            <span className="hidden sm:block xl:hidden text-[13px] text-slate-400 truncate">{pageTitle}</span>
            <h1 className="sr-only">{pageTitle}</h1>
            <nav className="hidden xl:flex xl:justify-self-center items-center gap-0.5 min-w-0" aria-label={t('Navigation principale', 'Main navigation')}>
              {NAV_ITEMS.map((item, index) => {
                const active = isItemActive(item);
                // Le compteur d'alertes n'est affiche qu'une fois, a droite de
                // la barre ; « Ajouter » vit dans l'en-tete de la flotte et
                // dans le tiroir du menu.
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    title={`${t(item.hint, item.hintEn)} · ${index + 1}`}
                    aria-current={active ? 'page' : undefined}
                    className="topnav-link focus-ring inline-flex items-center gap-1.5"
                  >
                    {t(item.short ?? item.label, item.shortEn ?? item.labelEn)}
                  </Link>
                );
              })}
              <Link href="/settings" aria-current={router.pathname === '/settings' ? 'page' : undefined} className="topnav-link focus-ring">
                {t('Paramètres', 'Settings')}
              </Link>
            </nav>
            <div className="ml-auto xl:justify-self-end shrink-0 flex items-center gap-4 text-[12px] text-slate-400 whitespace-nowrap">
              {backendDown && (
                <span className="inline-flex items-center gap-1.5 text-rose-400">
                  <span className="w-2 h-2 rounded-full bg-rose-500" aria-hidden="true" />
                  <span className="sm:hidden">{t('Serveur HS', 'Server down')}</span>
                  <span className="hidden sm:inline">{t('Serveur hors ligne', 'Server offline')}</span>
                </span>
              )}
              {crypto?.btcPriceEur !== undefined && (
                <span className="hidden 2xl:inline">BTC <span className="text-slate-200 tabular-nums">{fmtEur0(crypto.btcPriceEur)}</span></span>
              )}
              {organizations.length > 1 && (
                <select
                  value={activeOrgId}
                  onChange={(event) => void switchOrg(event.target.value)}
                  aria-label={t('Organisation', 'Organization')}
                  className="focus-ring hidden xl:block bg-obsidian-950 border border-white/10 rounded-md py-1 px-2 text-xs text-slate-300"
                >
                  {organizations.map((org) => (
                    <option key={org.id} value={org.id} style={{ background: 'var(--background-elevated)' }}>{org.name}</option>
                  ))}
                </select>
              )}
              {/* Serveur injoignable : on ne sait rien des alertes, donc pas de
                  « Aucune alerte » en vert a cote de « Serveur HS ». */}
              {!backendDown && badgesKnown && (
                <Link href="/alerts" className="focus-ring inline-flex items-center gap-1.5 rounded hover:text-slate-200">
                  <span className={`w-2 h-2 rounded-full ${alertsBadge > 0 ? 'bg-rose-500' : 'bg-emerald-500'}`} aria-hidden="true" />
                  {alertsBadge > 0
                    ? t(`${alertsBadge} alerte${alertsBadge > 1 ? 's' : ''}`, `${alertsBadge} alert${alertsBadge > 1 ? 's' : ''}`)
                    : t('Aucune alerte', 'No alerts')}
                </Link>
              )}
              {/* Sous 640 px, la deconnexion reste dans le menu (tiroir) : ses
                  24 px faisaient deborder la barre et couper l'heure. */}
              {authUser && (
                <button
                  type="button"
                  onClick={logout}
                  className="focus-ring hidden sm:block p-1 rounded text-slate-500 hover:text-slate-200"
                  aria-label={t('Déconnexion', 'Log out')}
                  title={t('Déconnexion', 'Log out')}
                >
                  <LogOut className="w-4 h-4" />
                </button>
              )}
              {/* Bascule clair / sombre du theme Releve. */}
              {/* Trois positions : automatique (suit le systeme), clair, sombre. */}
              {(theme === 'releve' || theme === 'releve-nuit') && (
                <button
                  type="button"
                  onClick={() => {
                    if (themeAuto) setTheme('releve');
                    else if (theme === 'releve') setTheme('releve-nuit');
                    else setThemeAuto(true);
                  }}
                  className="theme-toggle focus-ring p-1.5 rounded text-slate-400 hover:text-slate-100"
                  aria-label={themeAuto
                    ? t('Apparence : automatique. Passer en mode clair', 'Appearance: automatic. Switch to light mode')
                    : theme === 'releve'
                      ? t('Apparence : claire. Passer en mode sombre', 'Appearance: light. Switch to dark mode')
                      : t('Apparence : sombre. Revenir au mode automatique', 'Appearance: dark. Back to automatic')}
                  title={themeAuto ? t('Automatique (suit le système)', 'Automatic (follows the system)') : theme === 'releve' ? t('Mode clair', 'Light mode') : t('Mode sombre', 'Dark mode')}
                >
                  {themeAuto ? <SunMoon className="w-4 h-4" /> : theme === 'releve' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
                </button>
              )}
              <span className="tabular-nums" title={t('Heure locale', 'Local time')}>{clock || '··:··'}</span>
            </div>
          </div>

          <div className="shell-classic">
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
                <h1 className="text-[22px] md:text-[26px] leading-tight text-slate-100 font-semibold tracking-tight">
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
                <span className="text-slate-500 uppercase text-[11px] tracking-wider font-semibold">{t('Prix BTC', 'BTC price')}</span>
                <span className="font-mono text-slate-200">
                  {fmtEur0(crypto?.btcPriceEur)}{' '}
                  {crypto?.btcPriceUsd !== undefined && (
                    <span className="text-slate-500">${crypto.btcPriceUsd.toLocaleString(undefined, { maximumFractionDigits: 0 })}</span>
                  )}
                </span>
              </div>
              <div className="w-px h-4 bg-white/10" />
              <div className="flex items-baseline gap-2">
                <span className="text-slate-500 uppercase text-[11px] tracking-wider font-semibold">{t('Difficulté', 'Difficulty')}</span>
                <span className="font-mono text-slate-200">{fmtDifficulty(crypto?.difficulty)}</span>
              </div>
              {showProfit && (
                <>
                  <div className="w-px h-4 bg-white/10" />
                  <div className="flex items-baseline gap-2">
                    <span className="text-slate-500 uppercase text-[11px] tracking-wider font-semibold">{t('Est. flotte/jour', 'Est. fleet/day')}</span>
                    <span className="font-mono text-emerald-400">{fmtEur0(totals?.dailyNetEur)}</span>
                  </div>
                  <div className="w-px h-4 bg-white/10" />
                  <div className="flex items-baseline gap-2">
                    <span className="text-slate-500 uppercase text-[11px] tracking-wider font-semibold">{t('Est. flotte/mois', 'Est. fleet/month')}</span>
                    <span className="font-mono text-emerald-400">{fmtEur0(totals?.monthlyNetEur)}</span>
                  </div>
                  <div className="w-px h-4 bg-white/10" />
                  <div className="flex items-baseline gap-2">
                    <span className="text-slate-500 uppercase text-[11px] tracking-wider font-semibold">{t('Élec moy.', 'Avg. power')}</span>
                    <span className="font-mono text-slate-200">
                      {profitConfig?.elecCostEurKwh !== undefined ? `€${profitConfig.elecCostEurKwh.toFixed(3)}/kWh` : '—'}
                    </span>
                  </div>
                  <div className="w-px h-4 bg-white/10" />
                  <div className="flex items-baseline gap-2">
                    <span className="text-slate-500 uppercase text-[11px] tracking-wider font-semibold">{t('Frais pool moy.', 'Avg. pool fee')}</span>
                    <span className="font-mono text-slate-200">
                      {profitConfig?.poolFeePct !== undefined ? `${profitConfig.poolFeePct}%` : '—'}
                    </span>
                  </div>
                </>
              )}
            </div>
          </div>
          </div>
        </header>

        <div className="shell-content flex-1 p-4 sm:p-6 lg:p-8 space-y-6">
          <UpdateBanner />
          {children}
        </div>

        {/* Observatoire : sans barre latérale, ses liens discrets passent en
            pied de page. */}
        <footer className="shell-footer shell-content flex-wrap items-center gap-x-5 gap-y-2 px-4 sm:px-6 lg:px-8 pb-6 text-[11px] text-slate-500">
          <a href="https://github.com/Pixelpow/findmyminers" target="_blank" rel="noopener noreferrer" className="focus-ring inline-flex items-center gap-1 hover:text-slate-200 transition-colors">
            <Github className="w-3.5 h-3.5" /> GitHub
          </a>
          <a href="https://x.com/pixel_pow" target="_blank" rel="noopener noreferrer" className="focus-ring inline-flex items-center gap-1 hover:text-btc-500 transition-colors">
            <Twitter className="w-3 h-3" /> {t('par Pixel', 'by Pixel')}
          </a>
          <a href="https://mineshop.eu/?wpam_id=35" target="_blank" rel="noopener noreferrer" className="focus-ring inline-flex items-center gap-1 hover:text-btc-500 transition-colors">
            <ShoppingCart className="w-3 h-3" /> {t('Besoin d’un mineur ?', 'Need a miner?')}
          </a>
        </footer>
      </main>

      {/* Aide des raccourcis clavier — touche « ? » */}
      {shortcutsOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          data-modal-overlay
          onClick={() => setShortcutsOpen(false)}
        >
          <div className="absolute inset-0 bg-obsidian-950/70 backdrop-blur-sm fade-in" />
          <div
            ref={shortcutsDialog}
            role="dialog"
            aria-modal="true"
            aria-labelledby="shortcuts-title"
            tabIndex={-1}
            className="relative w-full max-w-sm nova-glass p-6 pop-in focus:outline-none"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between mb-4">
              <div>
                <div className="kicker">{t('Clavier', 'Keyboard')}</div>
                <h3 id="shortcuts-title" className="panel-title">{t('Raccourcis', 'Shortcuts')}</h3>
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
                ['1 – 7', t('Aller \u00e0 la page correspondante du menu', 'Jump to the matching menu page')],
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
