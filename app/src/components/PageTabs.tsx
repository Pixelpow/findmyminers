/**
 * Onglets horizontaux d'une page, avec un soulignement qui glisse d'un
 * onglet à l'autre.
 *
 * Deux usages : des onglets internes (Paramètres), pilotés par `onChange`,
 * ou des pages sœurs réunies sous une seule entrée du menu (Alertes /
 * Analyse), où chaque onglet est un lien. Défile horizontalement sur
 * téléphone plutôt que de passer à la ligne.
 */
import { useEffect, useRef, useState } from 'react';
import { LayoutGrid, Thermometer, Gauge, CalendarClock, Droplet } from 'lucide-react';
import Link from 'next/link';
import { motion } from 'framer-motion';
import { Bell, Lightbulb } from 'lucide-react';
import { useT } from '@/lib/i18n';

export type PageTab<Id extends string = string> = {
  id: Id;
  label: string;
  icon?: React.ComponentType<{ className?: string }>;
  /** Lien vers une autre page : l'onglet navigue au lieu d'appeler onChange. */
  href?: string;
  badge?: number;
};

export default function PageTabs<Id extends string>({
  tabs,
  active,
  onChange,
  layoutId = 'page-tabs',
}: {
  tabs: PageTab<Id>[];
  active: Id;
  onChange?: (id: Id) => void;
  /** À rendre unique si deux barres d'onglets cohabitent sur la même page. */
  layoutId?: string;
}) {
  // Sur téléphone la barre défile, sa barre de défilement masquée : le bord
  // qui cache encore des onglets s'estompe (classes more-left / more-right).
  const bar = useRef<HTMLDivElement | null>(null);
  const [more, setMore] = useState({ left: false, right: false });
  useEffect(() => {
    const element = bar.current;
    if (!element) return;
    const update = () => {
      const left = element.scrollLeft > 2;
      const right = element.scrollLeft + element.clientWidth < element.scrollWidth - 2;
      setMore((prev) => (prev.left === left && prev.right === right ? prev : { left, right }));
    };
    const observer = new ResizeObserver(update);
    observer.observe(element);
    element.addEventListener('scroll', update, { passive: true });
    return () => {
      observer.disconnect();
      element.removeEventListener('scroll', update);
    };
  }, []);

  // L'onglet actif est amené dans la barre, sans faire défiler la page.
  useEffect(() => {
    const element = bar.current;
    const current = element?.querySelector<HTMLElement>('.is-active');
    if (!element || !current) return;
    const target = current.offsetLeft - (element.clientWidth - current.offsetWidth) / 2;
    element.scrollTo({ left: Math.max(0, target) });
  }, [active, tabs.length]);

  return (
    <div ref={bar} role="tablist" className={`page-tabs ${more.left ? 'more-left' : ''} ${more.right ? 'more-right' : ''}`}>
      {tabs.map((tab) => {
        const isActive = tab.id === active;
        const content = (
          <>
            {tab.icon && <tab.icon className="w-4 h-4 shrink-0" />}
            <span>{tab.label}</span>
            {!!tab.badge && <span className="page-tabs-badge">{tab.badge}</span>}
            {isActive && (
              <motion.span
                layoutId={layoutId}
                className="page-tabs-indicator"
                transition={{ type: 'spring', stiffness: 500, damping: 40 }}
              />
            )}
          </>
        );
        const className = `page-tabs-item focus-ring ${isActive ? 'is-active' : ''}`;
        return tab.href ? (
          <Link key={tab.id} href={tab.href} role="tab" aria-selected={isActive} className={className} scroll={false}>
            {content}
          </Link>
        ) : (
          <button key={tab.id} type="button" role="tab" aria-selected={isActive} className={className} onClick={() => onChange?.(tab.id)}>
            {content}
          </button>
        );
      })}
    </div>
  );
}

/**
 * Onglets de l'entrée « Suivi » : deux pages, une seule place
 * dans le menu. Le journal dit ce qui s'est passé, l'analyse ce qu'il faut
 * en faire.
 */
export function InsightsTabs({ active }: { active: 'alerts' | 'analysis' }) {
  const t = useT();
  return (
    <PageTabs
      layoutId="insights-tabs"
      active={active}
      tabs={[
        { id: 'alerts', label: t('Incidents', 'Incidents'), icon: Bell, href: '/alerts' },
        { id: 'analysis', label: t('Records', 'Records'), icon: Lightbulb, href: '/advisor' },
      ]}
    />
  );
}

/**
 * Flotte : la vue d'ensemble et les temperatures, deux pages reunies sous une
 * seule entree du menu.
 */
export function FleetTabs({ active }: { active: 'overview' | 'temperatures' }) {
  const t = useT();
  return (
    <PageTabs
      layoutId="fleet-tabs"
      active={active}
      tabs={[
        { id: 'overview', label: t('Vue d’ensemble', 'Overview'), icon: LayoutGrid, href: '/dashboard' },
        { id: 'temperatures', label: t('Températures', 'Temperatures'), icon: Thermometer, href: '/temperatures' },
      ]}
    />
  );
}

/**
 * Reglages : les paliers, le planning (veille, Tempo, paliers par creneau) et
 * les pools, trois pages reunies sous une seule entree du menu.
 */
export function TuningTabs({ active }: { active: 'tiers' | 'planning' | 'pools' }) {
  const t = useT();
  return (
    <PageTabs
      layoutId="tuning-tabs"
      active={active}
      tabs={[
        { id: 'tiers', label: t('Paliers', 'Tiers'), icon: Gauge, href: '/overclock' },
        { id: 'planning', label: t('Planning', 'Schedule'), icon: CalendarClock, href: '/automation' },
        { id: 'pools', label: t('Pools', 'Pools'), icon: Droplet, href: '/pools' },
      ]}
    />
  );
}
