/**
 * Briques d'interface partagées par les pages de réglages : une section
 * titrée et expliquée, un interrupteur, et la barre d'enregistrement qui
 * n'apparaît que lorsqu'il y a quelque chose à enregistrer.
 */
import { useEffect, useRef, useState } from 'react';
import { animate, motion } from 'framer-motion';
import { useT } from '@/lib/i18n';

/** Carte de réglage : icône, titre, une phrase d'explication, puis le contenu. */
export function SettingSection({
  icon: Icon,
  title,
  description,
  aside,
  tone = 'default',
  children,
}: {
  icon?: React.ComponentType<{ className?: string }>;
  title: string;
  description?: React.ReactNode;
  /** Élément à droite du titre, typiquement un interrupteur. */
  aside?: React.ReactNode;
  tone?: 'default' | 'danger';
  children?: React.ReactNode;
}) {
  return (
    <section className={`setting-section ${tone === 'danger' ? 'is-danger' : ''}`}>
      <div className="flex items-start gap-4">
        {Icon && (
          <div className="setting-section-icon">
            <Icon className="w-[18px] h-[18px]" />
          </div>
        )}
        <div className="flex-1 min-w-0">
          <h2 className="text-[17px] font-semibold text-slate-100 tracking-tight">{title}</h2>
          {description && <p className="mt-1 text-[13.5px] leading-relaxed text-slate-400 max-w-[68ch]">{description}</p>}
        </div>
        {aside && <div className="shrink-0 pt-0.5">{aside}</div>}
      </div>
      {children && <div className="mt-5">{children}</div>}
    </section>
  );
}

/** Interrupteur on/off, lisible d'un coup d'œil (une case à cocher ne l'est pas). */
export function Switch({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  onChange: (next: boolean) => void;
  /** Libellé lu par les lecteurs d'écran. */
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`ui-switch focus-ring ${checked ? 'is-on' : ''}`}
    >
      <motion.span
        className="ui-switch-thumb"
        layout
        transition={{ type: 'spring', stiffness: 700, damping: 35 }}
      />
    </button>
  );
}

/**
 * Barre collée en bas de l'écran, visible seulement quand un réglage a
 * changé. Un seul bouton « Enregistrer » par page, au même endroit partout.
 */
export function SaveBar({
  dirty,
  saving,
  onSave,
  onReset,
}: {
  dirty: boolean;
  saving: boolean;
  onSave: () => void;
  onReset?: () => void;
}) {
  const t = useT();
  // Toujours montée, animée entre visible et cachée : un AnimatePresence
  // laissait la barre en place, invisible, par-dessus le contenu.
  return (
    <motion.div
      className="save-bar"
      initial={false}
      animate={dirty
        ? { y: 0, opacity: 1, visibility: 'visible' }
        : { y: 24, opacity: 0, transitionEnd: { visibility: 'hidden' } }}
      transition={{ duration: 0.2, ease: 'easeOut' }}
      style={{ pointerEvents: dirty ? 'auto' : 'none' }}
      aria-hidden={!dirty}
    >
      <span className="text-[13px] text-slate-300">{t('Modifications non enregistrées', 'Unsaved changes')}</span>
      <div className="flex items-center gap-2">
        {onReset && (
          <button type="button" className="btn-secondary focus-ring" onClick={onReset} disabled={saving || !dirty}>
            {t('Annuler', 'Discard')}
          </button>
        )}
        <button type="button" className="btn-primary focus-ring" onClick={onSave} disabled={saving || !dirty}>
          {saving ? t('Enregistrement…', 'Saving…') : t('Enregistrer', 'Save')}
        </button>
      </div>
    </motion.div>
  );
}

/**
 * Petite bulle « ? » à côté d'un terme technique. S'ouvre au survol et au
 * focus clavier ; sur téléphone, un toucher donne le focus au bouton.
 */
export function Hint({ children, label }: { children: React.ReactNode; label?: string }) {
  const t = useT();
  return (
    <span className="hint">
      <button type="button" className="hint-trigger focus-ring" aria-label={label || t('Explication', 'Explanation')}>?</button>
      <span role="tooltip" className="hint-bubble">{children}</span>
    </span>
  );
}

/**
 * Chiffre qui défile jusqu'à sa nouvelle valeur au lieu de sauter : l'œil
 * voit qu'il a changé, et dans quel sens. Au premier affichage, il monte
 * depuis zéro. Instantané si le système demande moins d'animations.
 */
export function AnimatedNumber({ value, format }: { value: number; format: (n: number) => string }) {
  const [display, setDisplay] = useState(0);
  const previous = useRef(0);
  useEffect(() => {
    const from = previous.current;
    previous.current = value;
    const reduce = typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const controls = animate(from, value, {
      duration: reduce ? 0 : 0.7,
      ease: [0.22, 1, 0.36, 1],
      onUpdate: setDisplay,
    });
    return () => controls.stop();
  }, [value]);
  return <>{format(display)}</>;
}
