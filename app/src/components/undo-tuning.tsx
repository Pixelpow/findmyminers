/**
 * « Annuler ce reglage » : remet les mineurs d'un reglage d'overclock a leur
 * frequence et leur tension d'avant. Deux clics, comme pour redemarrer : le
 * premier demande confirmation, rien ne part par megarde.
 */
import { useEffect, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { useT } from '@/lib/i18n';
import { useToast } from '@/components/ToastProvider';

type RevertResult = { minerId: string; name: string; ok: boolean; error?: string };

export function UndoTuningButton({
  batch,
  minerIds,
  onDone,
  className = '',
}: {
  batch: string;
  /** Seulement ces mineurs (fiche d'un mineur) ; par defaut, tout le reglage. */
  minerIds?: string[];
  onDone?: () => void;
  className?: string;
}) {
  const t = useT();
  const { toast } = useToast();
  const [state, setState] = useState<'idle' | 'confirm' | 'busy' | 'done'>('idle');

  // La confirmation retombe d'elle-meme : un clic oublie ne doit pas armer
  // l'annulation pour plus tard.
  useEffect(() => {
    if (state !== 'confirm') return;
    const timer = setTimeout(() => setState('idle'), 4000);
    return () => clearTimeout(timer);
  }, [state]);

  const run = async () => {
    if (state === 'idle') { setState('confirm'); return; }
    if (state !== 'confirm') return;
    setState('busy');
    try {
      const res = await fetch('/api/overclock/revert', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ batch, ...(minerIds ? { minerIds } : {}) }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || t('Annulation impossible', 'Undo failed'));
      const results = (json.results || []) as RevertResult[];
      const ok = results.filter((r) => r.ok);
      const failed = results.filter((r) => !r.ok);
      if (ok.length && !failed.length) {
        toast('success', ok.length === 1
          ? t(`${ok[0].name} est revenu à ses réglages d’avant.`, `${ok[0].name} is back to its previous settings.`)
          : t(`${ok.length} mineurs sont revenus à leurs réglages d’avant.`, `${ok.length} miners are back to their previous settings.`));
      } else if (ok.length) {
        toast('warning', t(
          `${ok.length} mineur(s) rétabli(s). ${failed[0].name} : ${failed[0].error}`,
          `${ok.length} miner(s) restored. ${failed[0].name}: ${failed[0].error}`,
        ));
      } else {
        throw new Error(failed[0] ? `${failed[0].name} : ${failed[0].error}` : t('Rien à annuler', 'Nothing to undo'));
      }
      setState('done');
      onDone?.();
    } catch (error) {
      toast('error', error instanceof Error ? error.message : t('Annulation impossible', 'Undo failed'));
      setState('idle');
    }
  };

  if (state === 'done') {
    return <span className={`text-[12px] text-slate-500 ${className}`}>{t('Annulé', 'Undone')}</span>;
  }
  return (
    <button
      type="button"
      onClick={() => void run()}
      disabled={state === 'busy'}
      className={`focus-ring inline-flex items-center gap-1 text-[12px] transition-colors disabled:opacity-50 ${
        state === 'confirm' ? 'text-amber-400 font-semibold' : 'text-slate-400 hover:text-slate-100'
      } ${className}`}
      title={t('Remet la fréquence et la tension d’avant ce réglage', 'Restores the frequency and voltage from before this tuning')}
    >
      <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
      {state === 'busy'
        ? t('Annulation…', 'Undoing…')
        : state === 'confirm'
          ? t('Confirmer l’annulation ?', 'Confirm undo?')
          : t('Annuler ce réglage', 'Undo this tuning')}
    </button>
  );
}
