/**
 * Paramètres › Accès à distance.
 *
 * Le même panneau sert des deux côtés (voir /api/cloud/link) :
 *   - sur l'appli de la maison, il la relie à un compte du serveur central,
 *     puis laisse autoriser ou non le pilotage à distance ;
 *   - sur le serveur central, il donne le code d'appairage et la liste des
 *     applis reliées.
 */
import { useCallback, useEffect, useState } from 'react';
import { Globe } from 'lucide-react';
import { SettingSection, Switch } from '@/components/ui';
import { useT } from '@/lib/i18n';
import { useToast } from '@/components/ToastProvider';
import TwoFactorPanel from '@/components/TwoFactorPanel';

type Agent = { id: string; name: string; lastSeenAt: number; remoteControl: boolean; appVersion?: string };
type State =
  | { mode: 'home'; linked: false }
  | { mode: 'home'; linked: true; url: string; orgName: string; remoteControl: boolean; lastPushAt: number; lastError: string | null }
  | { mode: 'server'; agents: Agent[]; code?: string; expiresAt?: number };

const fieldClass = 'ui-input focus-ring w-full min-h-10 px-3 rounded border text-[14px]';
const buttonClass = 'focus-ring inline-flex items-center min-h-10 px-4 rounded border border-white/20 text-[13.5px] font-medium text-slate-100 hover:bg-white/[0.06] disabled:opacity-50';

export default function RemoteAccessPanel() {
  const t = useT();
  const { toast } = useToast();
  const [state, setState] = useState<State | null>(null);
  const [busy, setBusy] = useState(false);
  const [url, setUrl] = useState('');
  const [code, setCode] = useState('');
  const [name, setName] = useState('');

  const call = useCallback(async (method: string, body?: unknown) => {
    setBusy(true);
    try {
      const res = await fetch('/api/cloud/link', {
        method,
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Erreur');
      setState((previous) => (json.mode === 'server' && previous?.mode === 'server' ? { ...previous, ...json } : json));
      return true;
    } catch (error) {
      toast('error', error instanceof Error ? error.message : t('Opération impossible', 'Operation failed'));
      return false;
    } finally {
      setBusy(false);
    }
  }, [t, toast]);

  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { void call('GET'); }, [call]);

  const ago = (ts: number) => {
    if (!ts) return t('jamais', 'never');
    const seconds = Math.max(0, Math.round((Date.now() - ts) / 1000));
    if (seconds < 90) return t(`il y a ${seconds} s`, `${seconds}s ago`);
    return t(`il y a ${Math.round(seconds / 60)} min`, `${Math.round(seconds / 60)} min ago`);
  };

  if (!state) return null;

  if (state.mode === 'server') {
    return (
      <>
      <SettingSection
        icon={Globe}
        title={t('Accès à distance', 'Remote access')}
        description={t(
          'Relie l’appli FindMyMiners de ta maison à ce compte : elle enverra l’état de ta flotte ici, et tu la consulteras d’où tu veux. Génère un code, puis saisis-le dans l’appli de la maison, dans Paramètres › Accès à distance.',
          'Link the FindMyMiners app at home to this account: it will send your fleet status here, so you can check it from anywhere. Generate a code, then enter it in the home app, under Settings › Remote access.',
        )}
      >
        <div className="mt-4 space-y-4">
          <div className="flex flex-wrap items-center gap-3">
            <button type="button" className={buttonClass} disabled={busy} onClick={() => void call('POST')}>
              {t('Générer un code d’appairage', 'Generate a pairing code')}
            </button>
            {state.code && (
              <span className="font-mono text-[22px] font-semibold tracking-[0.2em] text-slate-100" aria-label={t('Code d’appairage', 'Pairing code')}>{state.code}</span>
            )}
            {state.code && <span className="text-[13px] text-slate-400">{t('valable 15 minutes, utilisable une fois', 'valid for 15 minutes, single use')}</span>}
          </div>
          {state.agents.length === 0
            ? <p className="text-[13.5px] text-slate-400">{t('Aucune appli reliée pour l’instant.', 'No app linked yet.')}</p>
            : (
              <ul className="space-y-2">
                {state.agents.map((agent) => (
                  <li key={agent.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[13.5px]">
                    <span className="font-medium text-slate-100">{agent.name}</span>
                    <span className="text-slate-400">{t('vue', 'seen')} {ago(agent.lastSeenAt)}</span>
                    <span className="text-slate-400">{agent.remoteControl ? t('pilotage autorisé', 'control allowed') : t('consultation seule', 'read-only')}</span>
                    <button type="button" className="focus-ring ml-auto underline underline-offset-2 text-slate-200" disabled={busy} onClick={() => void call('DELETE', { agentId: agent.id })}>
                      {t('Révoquer', 'Revoke')}
                    </button>
                  </li>
                ))}
              </ul>
            )}
        </div>
      </SettingSection>
      <TwoFactorPanel />
      </>
    );
  }

  if (!state.linked) {
    return (
      <SettingSection
        icon={Globe}
        title={t('Accès à distance', 'Remote access')}
        description={t(
          'Pour consulter ta flotte hors de chez toi, relie cette appli à ton compte sur un serveur FindMyMiners. Elle lui enverra l’état de tes mineurs toutes les 20 secondes. La connexion part d’ici : aucun port à ouvrir sur ta box. Sans liaison, rien ne sort de ton réseau.',
          'To check your fleet away from home, link this app to your account on a FindMyMiners server. It will send your miners’ status every 20 seconds. The connection starts from here: no port to open on your router. Without a link, nothing leaves your network.',
        )}
      >
        <form
          className="mt-4 grid gap-3 max-w-xl"
          onSubmit={(event) => {
            event.preventDefault();
            void call('POST', { url, code, name }).then((ok) => { if (ok) setCode(''); });
          }}
        >
          <label className="grid gap-1 text-[13px] text-slate-300" htmlFor="remote-url">
            {t('Adresse du serveur', 'Server address')}
            <input id="remote-url" className={fieldClass} type="url" required placeholder="https://" value={url} onChange={(event) => setUrl(event.target.value)} />
          </label>
          <label className="grid gap-1 text-[13px] text-slate-300" htmlFor="remote-code">
            {t('Code d’appairage (affiché sur le serveur)', 'Pairing code (shown on the server)')}
            <input id="remote-code" className={`${fieldClass} font-mono tracking-[0.2em] uppercase`} required maxLength={12} autoComplete="off" value={code} onChange={(event) => setCode(event.target.value)} />
          </label>
          <label className="grid gap-1 text-[13px] text-slate-300" htmlFor="remote-name">
            {t('Nom de cette appli (facultatif)', 'Name of this app (optional)')}
            <input id="remote-name" className={fieldClass} maxLength={60} placeholder={t('Maison', 'Home')} value={name} onChange={(event) => setName(event.target.value)} />
          </label>
          <div><button type="submit" className={buttonClass} disabled={busy}>{t('Relier cette appli', 'Link this app')}</button></div>
        </form>
      </SettingSection>
    );
  }

  return (
    <SettingSection
      icon={Globe}
      title={t('Accès à distance', 'Remote access')}
      description={t(
        `Cette appli est reliée à ${state.url}. Elle lui envoie l’état de ta flotte toutes les 20 secondes.`,
        `This app is linked to ${state.url}. It sends your fleet status every 20 seconds.`,
      )}
    >
      <div className="mt-4 space-y-4">
        <p className="text-[13.5px] text-slate-300">
          {state.lastError
            ? t(`Dernier envoi en échec : ${state.lastError}`, `Last send failed: ${state.lastError}`)
            : t(`Dernier envoi ${ago(state.lastPushAt)}.`, `Last send ${ago(state.lastPushAt)}.`)}
        </p>
        <div className="flex items-start gap-4">
          <Switch
            checked={state.remoteControl}
            onChange={(next) => void call('PATCH', { remoteControl: next })}
            label={t('Autoriser le pilotage à distance', 'Allow remote control')}
          />
          <div className="text-[13.5px] text-slate-300 max-w-[62ch]">
            <div className="font-medium text-slate-100">{t('Autoriser le pilotage à distance', 'Allow remote control')}</div>
            <p className="mt-1 text-slate-400">
              {t(
                'Coupé : le serveur ne peut que lire. Activé : un ordre donné depuis ton compte (redémarrage, veille, ventilation, fréquence, tension) est exécuté ici, avec les mêmes bornes matérielles que sur place. Le changement de pool, la mise à jour du firmware et le retrait d’un mineur restent impossibles à distance.',
                'Off: the server can only read. On: a command given from your account (reboot, idle, fan, frequency, voltage) runs here, within the same hardware limits as on site. Changing the pool, updating firmware and removing a miner stay impossible remotely.',
              )}
            </p>
          </div>
        </div>
        <button type="button" className={buttonClass} disabled={busy} onClick={() => void call('DELETE')}>
          {t('Couper la liaison', 'Unlink')}
        </button>
      </div>
    </SettingSection>
  );
}
