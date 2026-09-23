/**
 * Onglets horizontaux d'une page, avec un soulignement qui glisse d'un
 * onglet à l'autre.
 *
 * Deux usages : des onglets internes (Paramètres), pilotés par `onChange`,
 * ou des pages sœurs réunies sous une seule entrée du menu (Alertes /
 * Analyse), où chaque onglet est un lien. Défile horizontalement sur
 * téléphone plutôt que de passer à la ligne.
 */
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
  return (
    <div role="tablist" className="page-tabs">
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
 * Onglets de l'entrée « Alertes & Analyse » : deux pages, une seule place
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
        { id: 'alerts', label: t('Journal des alertes', 'Alert log'), icon: Bell, href: '/alerts' },
        { id: 'analysis', label: t('Analyse & records', 'Analysis & records'), icon: Lightbulb, href: '/advisor' },
      ]}
    />
  );
}
