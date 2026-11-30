/**
 * Bandeau « mise à jour disponible », en tête de toutes les pages.
 *
 * Il n'apparaît que si une version plus récente que celle installée est
 * publiée. On peut l'écarter : il ne revient alors que pour la version
 * suivante (le choix est gardé sur cet appareil).
 */
import { useEffect, useState } from 'react';
import { useT } from '@/lib/i18n';

type Status = {
  version: string;
  update?: { updateAvailable: boolean; latest: { version: string; notes: string; url: string } | null };
};

const DISMISSED_KEY = 'fmm_update_dismissed';

export default function UpdateBanner() {
  const t = useT();
  const [status, setStatus] = useState<Status | null>(null);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    try { setDismissed(localStorage.getItem(DISMISSED_KEY)); } catch { /* stockage indisponible */ }
    void fetch('/api/app/version').then(async (res) => { if (res.ok) setStatus(await res.json()); }).catch(() => {});
  }, []);

  const latest = status?.update?.updateAvailable ? status.update.latest : null;
  if (!latest || dismissed === latest.version) return null;

  return (
    <section role="status" className="nova-glass border border-amber-500/35 px-5 py-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-[13.5px] text-slate-100">
        <span className="shrink-0 font-mono text-[11px] font-semibold px-1.5 py-0.5 rounded border bg-amber-500/10 text-amber-400 border-amber-500/20">{t('MISE À JOUR', 'UPDATE')}</span>
        <span className="flex-1 min-w-[14rem]">
          {t(
            `FindMyMiners ${latest.version} est disponible. Tu utilises la ${status?.version}.`,
            `FindMyMiners ${latest.version} is available. You are running ${status?.version}.`,
          )}
        </span>
        {latest.notes && (
          <button type="button" aria-expanded={open} onClick={() => setOpen((value) => !value)} className="focus-ring shrink-0 inline-flex items-center min-h-9 px-3 rounded border border-white/20 text-[12.5px] font-medium hover:bg-white/[0.06]">
            {open ? t('Masquer les nouveautés', 'Hide what’s new') : t('Voir les nouveautés', 'See what’s new')}
          </button>
        )}
        {latest.url && (
          <a href={latest.url} target="_blank" rel="noopener noreferrer" className="focus-ring shrink-0 inline-flex items-center min-h-9 px-3 rounded border border-white/20 text-[12.5px] font-medium hover:bg-white/[0.06]">
            {t('Télécharger', 'Download')}
          </a>
        )}
        <button
          type="button"
          onClick={() => {
            setDismissed(latest.version);
            try { localStorage.setItem(DISMISSED_KEY, latest.version); } catch { /* stockage indisponible */ }
          }}
          className="focus-ring shrink-0 inline-flex items-center min-h-9 px-3 rounded text-[12.5px] text-slate-400 hover:text-slate-100"
        >
          {t('Plus tard', 'Later')}
        </button>
      </div>
      {open && latest.notes && (
        <p className="mt-3 text-[13.5px] leading-relaxed text-slate-300 whitespace-pre-line max-w-[80ch]">{latest.notes}</p>
      )}
    </section>
  );
}
