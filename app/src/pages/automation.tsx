/**
 * Automatisation : tout ce que la flotte fait seule, sans qu'on y touche.
 *
 * Page à part entière depuis qu'elle a quitté les Paramètres : le menu y
 * menait déjà, mais l'en-tête affichait « Paramètres » et les onglets
 * internes la proposaient une seconde fois. Les quatre réglages de la page
 * partagent une seule barre d'enregistrement ; le planning d'overclock, qui
 * a son propre stockage, garde son bouton.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { TuningTabs } from '@/components/PageTabs';
import Head from 'next/head';
import { RotateCcw, PlaneTakeoff, Moon, Zap, Plus, Trash2 } from 'lucide-react';
import { useToast } from '@/components/ToastProvider';
import { SettingSection, Switch, SaveBar } from '@/components/ui';
import OcScheduler from '@/components/OcScheduler';
import { useT } from '@/lib/i18n';
import { notifyConfigChanged } from '@/lib/use-smart-polling';

type IdleWindowForm = {
  id: string;
  label?: string;
  days?: number[];
  startHour: number;
  endHour: number;
  minerIds?: string[];
};

type AutomationForm = {
  autoReboot: boolean;
  vacationMode: boolean;
  idleEnabled: boolean;
  idleWindows: IdleWindowForm[];
  tempoEnabled: boolean;
  tempoColours: string[];
  tempoPeakOnly: boolean;
};

const EMPTY_FORM: AutomationForm = {
  autoReboot: false,
  vacationMode: false,
  idleEnabled: false,
  idleWindows: [],
  tempoEnabled: false,
  tempoColours: ['rouge'],
  tempoPeakOnly: false,
};

/** Initiales des jours, dimanche en tete comme le renvoie getDay(). */
const DAY_INITIALS: [string, string][] = [
  ['D', 'S'], ['L', 'M'], ['M', 'T'], ['M', 'W'], ['J', 'T'], ['V', 'F'], ['S', 'S'],
];
const DAY_NAMES: [string, string][] = [
  ['Dimanche', 'Sunday'], ['Lundi', 'Monday'], ['Mardi', 'Tuesday'], ['Mercredi', 'Wednesday'],
  ['Jeudi', 'Thursday'], ['Vendredi', 'Friday'], ['Samedi', 'Saturday'],
];

const TEMPO_COLOURS = [
  ['rouge', 'Rouge', 'Red', '#f87171'],
  ['blanc', 'Blanc', 'White', '#94a3b8'],
  ['bleu', 'Bleu', 'Blue', '#6aa7ff'],
] as const;

export default function AutomationPage() {
  const t = useT();
  const { toast } = useToast();
  const [saved, setSaved] = useState<AutomationForm>(EMPTY_FORM);
  const [form, setForm] = useState<AutomationForm>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  // Tarif d'electricite choisi : « arret les jours rouges » compte sur la veille Tempo.
  const [tariffId, setTariffId] = useState<string | null>(null);

  useEffect(() => {
    (async () => {
      try {
        const res = await fetch('/api/miner/config');
        if (!res.ok) return;
        const config = await res.json();
        const loaded: AutomationForm = {
          autoReboot: !!config.autoReboot?.enabled,
          vacationMode: !!config.vacationMode?.enabled,
          idleEnabled: !!config.minerPower?.schedule?.enabled,
          idleWindows: (config.minerPower?.schedule?.windows || []) as IdleWindowForm[],
          tempoEnabled: !!config.minerPower?.tempo?.enabled,
          tempoColours: config.minerPower?.tempo?.colours?.length ? config.minerPower.tempo.colours : ['rouge'],
          tempoPeakOnly: !!config.minerPower?.tempo?.peakOnly,
        };
        setSaved(loaded);
        setForm(loaded);
        setTariffId(typeof config.profitability?.tariffId === 'string' ? config.profitability.tariffId : null);
      } catch { /* ignore */ }
    })();
  }, []);

  const dirty = useMemo(() => JSON.stringify(form) !== JSON.stringify(saved), [form, saved]);

  const patch = useCallback((next: Partial<AutomationForm>) => setForm((current) => ({ ...current, ...next })), []);
  const patchWindow = (index: number, next: Partial<IdleWindowForm>) =>
    setForm((current) => ({ ...current, idleWindows: current.idleWindows.map((w, i) => (i === index ? { ...w, ...next } : w)) }));

  const save = async () => {
    setSaving(true);
    try {
      const res = await fetch('/api/miner/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          autoReboot: { enabled: form.autoReboot },
          vacationMode: { enabled: form.vacationMode },
          minerPower: {
            schedule: { enabled: form.idleEnabled, windows: form.idleWindows },
            tempo: { enabled: form.tempoEnabled, colours: form.tempoColours, peakOnly: form.tempoPeakOnly },
          },
        }),
      });
      if (!res.ok) throw new Error('save failed');
      setSaved(form);
      notifyConfigChanged();
      toast('success', t('Automatisation enregistrée', 'Automation saved'));
    } catch {
      toast('error', t('Échec de l’enregistrement', 'Save failed'));
    } finally {
      setSaving(false);
    }
  };

  const hourInput = (value: number, onChange: (hour: number) => void, label: string) => (
    <input
      type="number"
      min={0}
      max={23}
      value={value}
      aria-label={label}
      onChange={(e) => onChange(Math.max(0, Math.min(23, Number(e.target.value) || 0)))}
      className="ui-input w-16 font-mono text-center"
    />
  );

  return (
    <>
      <Head><title>{`${t('Planning', 'Schedule')} · FindMyMiners`}</title></Head>

      <div className="grid gap-4 max-w-4xl pb-24 stagger">
        <TuningTabs active="planning" />
        <p className="page-intro mb-1">
          {t(
            'Ce que ta flotte fait toute seule : se relancer après une panne, se mettre en veille aux heures chères, changer de palier selon l’heure. Tout tourne sur le serveur, même navigateur fermé.',
            'What your fleet does on its own: restart after a failure, idle during expensive hours, switch tiers by time of day. Everything runs on the server, even with the browser closed.',
          )}
        </p>

        <SettingSection
          icon={RotateCcw}
          title={t('Redémarrage automatique', 'Automatic reboot')}
          description={t(
            'Si un mineur reste hors ligne plus de cinq minutes, l’application tente de le redémarrer.',
            'If a miner stays offline for more than five minutes, the app tries to restart it.',
          )}
          aside={<Switch checked={form.autoReboot} onChange={(v) => patch({ autoReboot: v })} label={t('Redémarrage automatique', 'Automatic reboot')} />}
        />

        <SettingSection
          icon={PlaneTakeoff}
          title={t('Mode vacances', 'Vacation mode')}
          description={t(
            'Pendant ton absence, aucune action de récupération n’est lancée, et le tableau de bord le signale clairement.',
            'While you’re away, no recovery action is triggered, and the dashboard says so clearly.',
          )}
          aside={<Switch checked={form.vacationMode} onChange={(v) => patch({ vacationMode: v })} label={t('Mode vacances', 'Vacation mode')} />}
        />

        <SettingSection
          icon={Moon}
          title={t('Veille programmée', 'Scheduled idle')}
          description={t(
            'Pendant un créneau, les mineurs descendent à leur fréquence minimale : ils consomment presque plus rien, puis reprennent leurs réglages à la fin. Un mineur arrêté à la main reste arrêté.',
            'During a window, miners drop to their minimum frequency: they draw almost nothing, then restore their settings when it ends. A miner stopped by hand stays stopped.',
          )}
          aside={<Switch checked={form.idleEnabled} onChange={(v) => patch({ idleEnabled: v })} label={t('Veille programmée', 'Scheduled idle')} />}
        >
          <div className={`grid gap-3 transition-opacity ${form.idleEnabled ? '' : 'opacity-50'}`}>
            {form.idleWindows.length === 0 && (
              <div className="text-[13px] text-slate-500">
                {t('Aucun créneau pour l’instant. Exemple : la nuit de 23 h à 7 h, ou pendant les heures pleines.', 'No window yet. For example: overnight from 11pm to 7am, or during peak hours.')}
              </div>
            )}
            {form.idleWindows.map((window, index) => (
              <div key={window.id} className="rounded-md border border-white/[0.08] bg-white/[0.015] p-4 grid gap-3">
                <div className="flex items-center gap-2">
                  <input
                    value={window.label || ''}
                    onChange={(e) => patchWindow(index, { label: e.target.value })}
                    placeholder={t('Nom du créneau (nuit, heures pleines…)', 'Window name (night, peak hours…)')}
                    className="ui-input flex-1 min-w-0"
                  />
                  <button
                    type="button"
                    onClick={() => patch({ idleWindows: form.idleWindows.filter((_, i) => i !== index) })}
                    className="focus-ring p-2 text-slate-500 hover:text-rose-400 transition-colors"
                    aria-label={t('Supprimer ce créneau', 'Remove this window')}
                    title={t('Supprimer ce créneau', 'Remove this window')}
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
                <div className="flex items-center gap-x-4 gap-y-3 flex-wrap text-[13px] text-slate-400">
                  <label className="flex items-center gap-2">
                    {t('De', 'From')}
                    {hourInput(window.startHour, (h) => patchWindow(index, { startHour: h }), t('Heure de début', 'Start hour'))}
                    h
                  </label>
                  <label className="flex items-center gap-2">
                    {t('à', 'to')}
                    {hourInput(window.endHour, (h) => patchWindow(index, { endHour: h }), t('Heure de fin', 'End hour'))}
                    h
                  </label>
                  <div className="flex gap-1.5" role="group" aria-label={t('Jours', 'Days')}>
                    {DAY_INITIALS.map(([fr, en], day) => {
                      const on = !window.days?.length || window.days.includes(day);
                      return (
                        <button
                          key={day}
                          type="button"
                          aria-pressed={on}
                          title={t(DAY_NAMES[day][0], DAY_NAMES[day][1])}
                          onClick={() => {
                            // Liste vide = tous les jours : on la developpe avant de retirer.
                            const days = window.days?.length ? window.days : [0, 1, 2, 3, 4, 5, 6];
                            patchWindow(index, { days: days.includes(day) ? days.filter((d) => d !== day) : [...days, day].sort() });
                          }}
                          className={`focus-ring w-7 h-7 rounded text-[12px] border transition-colors ${
                            on ? 'bg-btc-500/15 border-btc-500/40 text-btc-400' : 'border-white/10 text-slate-500 hover:text-slate-300'
                          }`}
                        >
                          {t(fr, en)}
                        </button>
                      );
                    })}
                  </div>
                  <span className="text-[12.5px] text-slate-500">
                    {window.minerIds?.length
                      ? t(`${window.minerIds.length} mineur(s) concerné(s)`, `${window.minerIds.length} miner(s) affected`)
                      : t('Toute la flotte', 'The whole fleet')}
                  </span>
                </div>
              </div>
            ))}
            <div>
              <button
                type="button"
                className="btn-secondary focus-ring"
                onClick={() => patch({ idleWindows: [...form.idleWindows, { id: `w${Date.now()}`, startHour: 23, endHour: 7 }] })}
              >
                <Plus className="w-4 h-4" /> {t('Ajouter un créneau', 'Add a window')}
              </button>
            </div>
          </div>
        </SettingSection>

        <SettingSection
          icon={Zap}
          title={t('Veille selon le tarif Tempo', 'Idle on Tempo days')}
          description={t(
            'Pour les contrats EDF Tempo. Un jour rouge coûte jusqu’à six fois un jour bleu pour les mêmes satoshis. La couleur est vérifiée chaque heure ; si elle est introuvable, la flotte continue de miner.',
            'For EDF Tempo contracts (France). A red day costs up to six times a blue one for the same satoshis. The colour is checked hourly; if it can’t be read, the fleet keeps mining.',
          )}
          aside={<Switch checked={form.tempoEnabled} onChange={(v) => patch({ tempoEnabled: v })} label={t('Veille Tempo', 'Tempo idle')} />}
        >
          {/* Le tarif choisi suppose deja l'arret les jours rouges : sans cette
              veille, son prix moyen est faux et l'hiver coute cher. */}
          {tariffId === 'edf-tempo-pause-rouge' && !(form.tempoEnabled && form.tempoColours.includes('rouge')) && (
            <div className="mb-4 flex flex-wrap items-center gap-3 rounded-md border border-amber-500/25 bg-amber-500/[0.06] px-3 py-2.5 text-[12.5px] text-amber-200">
              <span className="flex-1 min-w-[14rem]">
                {t(
                  'Ton tarif est « Tempo — arrêt les jours rouges » : il compte sur cette veille. Sans elle, de novembre à mars, la flotte mine au prix rouge (jusqu’à €0.73/kWh en heures pleines).',
                  'Your tariff is “Tempo — paused on red days”: it relies on this idle. Without it, from November to March the fleet mines at the red price (up to €0.73/kWh at peak hours).',
                )}
              </span>
              <button
                type="button"
                onClick={() => patch({ tempoEnabled: true, tempoColours: form.tempoColours.includes('rouge') ? form.tempoColours : [...form.tempoColours, 'rouge'] })}
                className="focus-ring px-3 py-1.5 rounded border border-amber-500/40 text-amber-200 hover:bg-amber-500/10 transition-colors"
              >
                {t('Activer pour les jours rouges', 'Turn on for red days')}
              </button>
            </div>
          )}
          <div className={`transition-opacity ${form.tempoEnabled ? '' : 'opacity-50'}`}>
            <div className="text-[12.5px] text-slate-400 mb-2">{t('Mettre en veille les jours :', 'Idle on these days:')}</div>
            <div className="flex gap-2 flex-wrap">
              {TEMPO_COLOURS.map(([key, fr, en, colour]) => {
                const on = form.tempoColours.includes(key);
                return (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={on}
                    onClick={() => patch({ tempoColours: on ? form.tempoColours.filter((c) => c !== key) : [...form.tempoColours, key] })}
                    className="focus-ring px-3.5 py-1.5 rounded-md text-[13px] border transition-colors"
                    style={{
                      background: on ? `${colour}22` : 'transparent',
                      borderColor: on ? colour : 'rgba(255,255,255,0.1)',
                      color: on ? colour : '#8b827a',
                    }}
                  >
                    {t(fr, en)}
                  </button>
                );
              })}
            </div>
            <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
              <div className="text-[12.5px] text-slate-400 max-w-xl">
                {t(
                  'Seulement en heures pleines (6 h - 22 h). Le prix de nuit reste bas même un jour rouge : la flotte reprend à 22 h et se rendort à 6 h.',
                  'Peak hours only (6 am - 10 pm). The night price stays low even on a red day: the fleet resumes at 10 pm and idles again at 6 am.',
                )}
              </div>
              <Switch checked={form.tempoPeakOnly} onChange={(v) => patch({ tempoPeakOnly: v })} label={t('Heures pleines seulement', 'Peak hours only')} />
            </div>
          </div>
        </SettingSection>

        {/* Le planning des paliers d'overclock : programmer releve de
            l'automatisation, pas du reglage d'une machine. */}
        <OcScheduler />
      </div>

      <SaveBar dirty={dirty} saving={saving} onSave={() => void save()} onReset={() => setForm(saved)} />
    </>
  );
}
