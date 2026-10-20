/**
 * Planification horaire des paliers d'overclock.
 *
 * Elle vivait dans la page Overclock, qui melait le reglage manuel d'une
 * machine et la programmation de toute la flotte. Programmer releve de
 * l'automatisation : elle a rejoint l'onglet du meme nom, aux cotes du
 * redemarrage automatique, du mode vacances et de la veille programmee.
 *
 * L'application se fait cote serveur depuis le poll de la flotte : le planning
 * tient navigateur ferme.
 */
import { useEffect, useState } from 'react';
import { Clock, Plus, Save, Trash2 } from 'lucide-react';
import { FAN_MIN_PERCENT, TIER_META, TIER_ORDER, type OcTier } from '@/lib/overclock';
import { useToast } from '@/components/ToastProvider';
import { useT } from '@/lib/i18n';

export type ScheduleWindow = {
  id: string;
  label: string;
  startHour: number;
  endHour: number;
  tier: OcTier;
  days: number[];
  fanPercent?: number;
};

export type OcSchedule = {
  enabled: boolean;
  defaultTier: OcTier;
  windows: ScheduleWindow[];
};

const DAY_LABELS = ['Dim', 'Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam'];
const DAY_LABELS_EN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function newWindowId() {
  return `oc-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

/** Palier actif pour une heure et un jour donnes (miroir client du scheduler). */
function tierAtHour(windows: ScheduleWindow[], defaultTier: OcTier, hour: number, day: number): OcTier {
  for (const w of windows) {
    const dayOk = !w.days || w.days.length === 0 || w.days.includes(day);
    if (!dayOk) continue;
    const inWindow = w.startHour === w.endHour
      ? true
      : w.startHour < w.endHour
        ? hour >= w.startHour && hour < w.endHour
        : hour >= w.startHour || hour < w.endHour;
    if (inWindow) return w.tier;
  }
  return defaultTier;
}

export default function OcScheduler() {
  const t = useT();
  const { toast } = useToast();
  const [schedule, setSchedule] = useState<OcSchedule>({ enabled: false, defaultTier: 'balanced', windows: [] });
  const [savingSchedule, setSavingSchedule] = useState(false);
  const [previewDay, setPreviewDay] = useState(new Date().getDay());

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch('/api/miner/config');
        if (!res.ok) return;
        const config = await res.json();
        if (config.ocSchedule) {
          setSchedule({
            enabled: !!config.ocSchedule.enabled,
            defaultTier: config.ocSchedule.defaultTier || 'balanced',
            windows: Array.isArray(config.ocSchedule.windows) ? config.ocSchedule.windows : [],
          });
        } else if (config.nightSchedule?.enabled) {
          // Migration douce : reprend l'ancien mode nuit comme creneau Eco.
          setSchedule({
            enabled: false,
            defaultTier: 'balanced',
            windows: [{
              id: newWindowId(),
              label: 'Nuit (repris du mode nuit)',
              startHour: config.nightSchedule.startHour ?? 22,
              endHour: config.nightSchedule.endHour ?? 7,
              tier: 'eco',
              days: [],
              fanPercent: config.nightSchedule.fanPercent,
            }],
          });
        }
      } catch { /* ignore */ }
    })();
  }, []);

  const addWindow = () =>
    setSchedule((s) => ({
      ...s,
      windows: [...s.windows, { id: newWindowId(), label: 'Nuit', startHour: 22, endHour: 7, tier: 'eco', days: [], fanPercent: 40 }],
    }));

  const updateWindow = (id: string, patch: Partial<ScheduleWindow>) =>
    setSchedule((s) => ({ ...s, windows: s.windows.map((w) => (w.id === id ? { ...w, ...patch } : w)) }));

  const removeWindow = (id: string) =>
    setSchedule((s) => ({ ...s, windows: s.windows.filter((w) => w.id !== id) }));

  const toggleWindowDay = (id: string, day: number) =>
    setSchedule((s) => ({
      ...s,
      windows: s.windows.map((w) => {
        if (w.id !== id) return w;
        const days = w.days.includes(day) ? w.days.filter((d) => d !== day) : [...w.days, day].sort();
        return { ...w, days };
      }),
    }));

  const saveSchedule = async () => {
    setSavingSchedule(true);
    try {
      const res = await fetch('/api/miner/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ocSchedule: schedule }),
      });
      if (!res.ok) throw new Error('Échec de l’enregistrement');
      toast('success', schedule.enabled ? t('Planification enregistrée et active', 'Schedule saved and active') : t('Planification enregistrée (désactivée)', 'Schedule saved (disabled)'));
    } catch (error) {
      toast('error', error instanceof Error ? error.message : t('Enregistrement échoué', 'Save failed'));
    } finally {
      setSavingSchedule(false);
    }
  };

  return (
      <section className="nova-glass rounded-2xl p-6">
        <div className="flex flex-wrap items-center gap-3 mb-4">
          <Clock className="w-[18px] h-[18px] text-blue-400" />
          <h3 className="text-sm font-semibold text-slate-200">{t('Planification horaire', 'Time scheduling')}</h3>
          <label className="ml-auto flex items-center gap-2 text-[13px] text-slate-300 cursor-pointer">
            <input type="checkbox" checked={schedule.enabled} onChange={(e) => setSchedule((s) => ({ ...s, enabled: e.target.checked }))} className="accent-btc-500 w-4 h-4" />
            {t('Activer le planning', 'Enable schedule')}
          </label>
        </div>
        <p className="text-[12px] text-slate-400 mb-4 leading-relaxed max-w-3xl">
          {t('Programme des créneaux (ex. Éco la nuit, Turbo en journée). Le palier est appliqué automatiquement côté serveur — même navigateur fermé. Hors créneau, le palier par défaut s’applique. Le mode vacances suspend le planning.', 'Schedule time windows (e.g. Eco at night, Turbo during the day). The tier is applied automatically server-side — even with the browser closed. Outside any window, the default tier applies. Vacation mode pauses the schedule.')}
        </p>

        {/* Timeline 24h */}
        <div className="mb-5">
          <div className="flex items-center gap-2 mb-2">
            <span className="text-[11px] text-slate-500">{t('Aperçu', 'Preview')}</span>
            <select value={previewDay} onChange={(e) => setPreviewDay(Number(e.target.value))} aria-label={t('Jour de l’aperçu', 'Preview day')} className="bg-obsidian-950 border border-white/10 rounded-md py-0.5 px-1.5 text-[11px] text-slate-300">
              {DAY_LABELS.map((d, i) => <option key={i} value={i} style={{ background: 'var(--background-elevated)' }}>{t(d, DAY_LABELS_EN[i])}</option>)}
            </select>
          </div>
          <div className="flex rounded-lg overflow-hidden border border-white/5">
            {Array.from({ length: 24 }, (_, h) => {
              const tier = schedule.enabled ? tierAtHour(schedule.windows, schedule.defaultTier, h, previewDay) : schedule.defaultTier;
              const meta = TIER_META[tier];
              return (
                <div key={h} className={`flex-1 h-9 border-r border-obsidian-950/50 last:border-0 ${meta.chip}`} title={`${String(h).padStart(2, '0')}:00 — ${meta.label}`} />
              );
            })}
          </div>
          <div className="flex justify-between text-[11px] text-slate-600 mt-1 px-0.5"><span>00h</span><span>06h</span><span>12h</span><span>18h</span><span>24h</span></div>
        </div>

        {/* Palier par défaut */}
        <div className="flex flex-wrap items-center gap-3 mb-4">
          <span className="text-[12px] text-slate-400">{t('Hors créneau', 'Outside windows')} :</span>
          <div className="flex gap-1.5">
            {TIER_ORDER.map((tier) => (
              <button key={tier} onClick={() => setSchedule((s) => ({ ...s, defaultTier: tier }))} className={`focus-ring px-2.5 py-1 rounded-md text-[12px] border transition-colors ${schedule.defaultTier === tier ? `${TIER_META[tier].chip} ${TIER_META[tier].text}` : 'border-white/5 text-slate-400 hover:bg-white/[0.04]'}`}>
                {TIER_META[tier].emoji} {TIER_META[tier].label}
              </button>
            ))}
          </div>
        </div>

        {/* Créneaux */}
        <div className="space-y-3">
          {schedule.windows.map((w) => (
            <div key={w.id} className="rounded-xl border border-white/5 bg-white/[0.02] p-4">
              <div className="flex flex-wrap items-end gap-3">
                <div className="flex-1 min-w-[140px]">
                  <label htmlFor={`oc-${w.id}-name`} className="block text-[11px] text-slate-500 mb-1">{t('Nom', 'Name')}</label>
                  <input id={`oc-${w.id}-name`} value={w.label} onChange={(e) => updateWindow(w.id, { label: e.target.value })} className="focus-ring w-full bg-obsidian-950 border border-white/10 rounded-lg py-1.5 px-2.5 text-[13px] text-slate-200" />
                </div>
                <div>
                  <label htmlFor={`oc-${w.id}-start`} className="block text-[11px] text-slate-500 mb-1">{t('De', 'From')}</label>
                  <select id={`oc-${w.id}-start`} value={w.startHour} onChange={(e) => updateWindow(w.id, { startHour: Number(e.target.value) })} className="bg-obsidian-950 border border-white/10 rounded-lg py-1.5 px-2 text-[13px] text-slate-200">
                    {Array.from({ length: 24 }, (_, i) => <option key={i} value={i} style={{ background: 'var(--background-elevated)' }}>{String(i).padStart(2, '0')}:00</option>)}
                  </select>
                </div>
                <div>
                  <label htmlFor={`oc-${w.id}-end`} className="block text-[11px] text-slate-500 mb-1">{t('À', 'To')}</label>
                  <select id={`oc-${w.id}-end`} value={w.endHour} onChange={(e) => updateWindow(w.id, { endHour: Number(e.target.value) })} className="bg-obsidian-950 border border-white/10 rounded-lg py-1.5 px-2 text-[13px] text-slate-200">
                    {Array.from({ length: 24 }, (_, i) => <option key={i} value={i} style={{ background: 'var(--background-elevated)' }}>{String(i).padStart(2, '0')}:00</option>)}
                  </select>
                </div>
                <div>
                  <label htmlFor={`oc-${w.id}-tier`} className="block text-[11px] text-slate-500 mb-1">{t('Palier', 'Tier')}</label>
                  <select id={`oc-${w.id}-tier`} value={w.tier} onChange={(e) => updateWindow(w.id, { tier: e.target.value as OcTier })} className="bg-obsidian-950 border border-white/10 rounded-lg py-1.5 px-2 text-[13px] text-slate-200">
                    {TIER_ORDER.map((t) => <option key={t} value={t} style={{ background: 'var(--background-elevated)' }}>{TIER_META[t].label}</option>)}
                  </select>
                </div>
                <div className="w-20">
                  <label htmlFor={`oc-${w.id}-fan`} className="block text-[11px] text-slate-500 mb-1">{t('Ventilo %', 'Fan %')}</label>
                  {/* Vide = regulation automatique du mineur. Jamais sous FAN_MIN_PERCENT :
                      la consigne coupe la regulation, et a 0 % la puce grille. */}
                  <input
                    id={`oc-${w.id}-fan`}
                    type="number"
                    min={FAN_MIN_PERCENT}
                    max={100}
                    value={w.fanPercent ?? ''}
                    placeholder="auto"
                    onChange={(e) => updateWindow(w.id, { fanPercent: e.target.value === '' ? undefined : Number(e.target.value) })}
                    onBlur={(e) => {
                      if (e.target.value === '') return;
                      const pct = Number(e.target.value);
                      updateWindow(w.id, { fanPercent: Number.isFinite(pct) ? Math.min(100, Math.max(FAN_MIN_PERCENT, Math.round(pct))) : undefined });
                    }}
                    className="focus-ring w-full bg-obsidian-950 border border-white/10 rounded-lg py-1.5 px-2 text-[13px] text-slate-200"
                  />
                </div>
                <button onClick={() => removeWindow(w.id)} className="focus-ring p-2 rounded-lg text-slate-500 hover:text-rose-400 hover:bg-rose-500/10 transition-colors" title={t('Supprimer ce créneau', 'Remove this window')}>
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
              <div className="flex items-center gap-1.5 mt-3">
                <span className="text-[11px] text-slate-500 mr-1">{t('Jours', 'Days')} :</span>
                {DAY_LABELS.map((d, i) => {
                  const on = w.days.length === 0 || w.days.includes(i);
                  const allDays = w.days.length === 0;
                  return (
                    <button key={i} onClick={() => toggleWindowDay(w.id, i)} className={`focus-ring px-2 py-0.5 rounded text-[11px] border transition-colors ${on ? 'bg-btc-500/10 border-btc-500/25 text-btc-400' : 'border-white/5 text-slate-500 hover:bg-white/[0.04]'}`} title={allDays ? t('Tous les jours (clique pour restreindre)', 'Every day (click to restrict)') : undefined}>
                      {t(d, DAY_LABELS_EN[i])}
                    </button>
                  );
                })}
                {w.days.length === 0 && <span className="text-[11px] text-slate-600 ml-1">{t('tous les jours', 'every day')}</span>}
              </div>
            </div>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-3 mt-4">
          <button onClick={addWindow} className="focus-ring inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-[13px] text-slate-300 border border-white/10 hover:bg-white/[0.04] transition-colors">
            <Plus className="w-4 h-4" /> {t('Ajouter un créneau', 'Add a window')}
          </button>
          <button onClick={saveSchedule} disabled={savingSchedule} className="focus-ring inline-flex items-center gap-1.5 px-4 py-2 rounded-lg text-[13px] font-semibold bg-btc-500/15 text-btc-400 border border-btc-500/30 hover:bg-btc-500/25 transition-colors disabled:opacity-50 ml-auto">
            <Save className="w-4 h-4" /> {savingSchedule ? t('Enregistrement…', 'Saving…') : t('Enregistrer la planification', 'Save schedule')}
          </button>
        </div>
      </section>
  );
}
