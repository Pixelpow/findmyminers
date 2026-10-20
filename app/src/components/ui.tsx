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
  const bubble = useRef<HTMLSpanElement | null>(null);
  // Centrée sur le « ? », la bulle sortait de l'écran près d'un bord (ou
  // d'un tableau qui défile) : à l'ouverture, on la décale juste assez.
  const fit = () => {
    const element = bubble.current;
    if (!element) return;
    element.style.setProperty('--hint-dx', '0px');
    const rect = element.getBoundingClientRect();
    let left = 8;
    let right = document.documentElement.clientWidth - 8;
    for (let parent = element.parentElement; parent; parent = parent.parentElement) {
      if (getComputedStyle(parent).overflowX === 'visible') continue;
      const box = parent.getBoundingClientRect();
      left = Math.max(left, box.left + 4);
      right = Math.min(right, box.right - 4);
    }
    const dx = rect.left < left || rect.width > right - left ? left - rect.left
      : rect.right > right ? right - rect.right : 0;
    element.style.setProperty('--hint-dx', `${Math.round(dx)}px`);
  };
  return (
    <span className="hint" onPointerEnter={fit} onFocus={fit}>
      <button type="button" className="hint-trigger focus-ring" aria-label={label || t('Explication', 'Explanation')}>?</button>
      <span ref={bubble} role="tooltip" className="hint-bubble">{children}</span>
    </span>
  );
}

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Fenêtre modale accessible. À poser sur le panneau (avec role="dialog",
 * aria-modal et tabIndex={-1}) : à l'ouverture, le focus va dans la fenêtre
 * (un champ autoFocus le garde, sinon le panneau lui-même, pour ne pas ouvrir
 * le clavier d'un téléphone) ; Tab tourne à l'intérieur ; à la fermeture, le
 * focus revient d'où il venait. Échap ferme déjà toutes les fenêtres
 * (raccourci global de _app).
 */
export function useDialog<T extends HTMLElement>(open: boolean) {
  const ref = useRef<T | null>(null);
  // Dernier élément focalisé hors des fenêtres : celui qui a ouvert celle-ci.
  // Lu au moment de l'ouverture, il serait déjà le champ autoFocus.
  const opener = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (open) return;
    const track = (event: FocusEvent) => {
      if (event.target instanceof HTMLElement && !event.target.closest('[role="dialog"]')) opener.current = event.target;
    };
    document.addEventListener('focusin', track);
    return () => document.removeEventListener('focusin', track);
  }, [open]);
  useEffect(() => {
    const panel = ref.current;
    if (!open || !panel) return;
    const previous = opener.current;
    if (!panel.contains(document.activeElement)) panel.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return;
      const items = [...panel.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((element) => element.offsetParent !== null);
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (event.shiftKey && (document.activeElement === first || document.activeElement === panel)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    panel.addEventListener('keydown', onKeyDown);
    return () => {
      panel.removeEventListener('keydown', onKeyDown);
      if (previous?.isConnected) previous.focus({ preventScroll: true });
    };
  }, [open]);
  return ref;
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
