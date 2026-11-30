/**
 * Paramètres › Double authentification (serveur central seulement).
 *
 * Activation en deux temps : le serveur donne un secret à recopier dans une
 * appli d'authentification, puis on confirme avec un premier code. Le pilotage
 * à distance n'est possible que si tous les comptes de l'organisation l'ont
 * activée (server/saas-auth, orgHasTwoFactor).
 */
import { useCallback, useEffect, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { SettingSection } from '@/components/ui';
import { useT } from '@/lib/i18n';
import { useToast } from '@/components/ToastProvider';

const fieldClass = 'ui-input focus-ring min-h-10 px-3 rounded border text-[14px]';
const buttonClass = 'focus-ring inline-flex items-center min-h-10 px-4 rounded border border-white/20 text-[13.5px] font-medium text-slate-100 hover:bg-white/[0.06] disabled:opacity-50';

export default function TwoFactorPanel() {
  const t = useT();
  const { toast } = useToast();
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [setup, setSetup] = useState<{ secret: string; uri: string } | null>(null);
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [removing, setRemoving] = useState(false);
  const [busy, setBusy] = useState(false);

  const post = useCallback(async (body: Record<string, string>) => {
    setBusy(true);
    try {
      const res = await fetch('/api/auth/totp', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Erreur');
      return json as { enabled?: boolean; secret?: string; uri?: string };
    } catch (error) {
      toast('error', error instanceof Error ? error.message : t('Opération impossible', 'Operation failed'));
      return null;
    } finally {
      setBusy(false);
    }
  }, [t, toast]);

  useEffect(() => {
    void fetch('/api/auth/totp').then(async (res) => {
      if (res.ok) setEnabled(Boolean((await res.json()).enabled));
    }).catch(() => {});
  }, []);

  if (enabled === null) return null;
  // Le secret par groupes de quatre : plus facile à recopier à la main.
  const spaced = (secret: string) => secret.replace(/(.{4})/g, '$1 ').trim();

  return (
    <SettingSection
      icon={ShieldCheck}
      title={t('Double authentification', 'Two-factor authentication')}
      description={enabled
        ? t('Active : à chaque connexion, ton mot de passe ne suffit pas, il faut aussi le code de ton appli d’authentification.', 'On: at each sign-in your password is not enough, the code from your authenticator app is required too.')
        : t('À la connexion, un code à six chiffres de ton téléphone s’ajoute au mot de passe. Elle est obligatoire pour piloter tes mineurs à distance : sans elle, un mot de passe volé suffirait à leur envoyer des ordres.', 'At sign-in, a six-digit code from your phone is added to the password. It is required to control your miners remotely: without it, a stolen password would be enough to send them commands.')}
    >
      <div className="mt-4 space-y-4">
        {!enabled && !setup && (
          <button type="button" className={buttonClass} disabled={busy} onClick={() => void post({ action: 'setup' }).then((json) => { if (json?.secret && json.uri) setSetup({ secret: json.secret, uri: json.uri }); })}>
            {t('Activer la double authentification', 'Turn on two-factor authentication')}
          </button>
        )}

        {!enabled && setup && (
          <form
            className="grid gap-4 max-w-xl"
            onSubmit={(event) => {
              event.preventDefault();
              void post({ action: 'enable', code }).then((json) => {
                if (json?.enabled) {
                  setEnabled(true);
                  setSetup(null);
                  setCode('');
                  toast('success', t('Double authentification activée', 'Two-factor authentication is on'));
                }
              });
            }}
          >
            <div className="text-[13.5px] text-slate-300 space-y-2">
              <p>{t('1. Dans ton appli d’authentification (Aegis, 2FAS, Google Authenticator, Bitwarden…), ajoute un compte et saisis cette clé :', '1. In your authenticator app (Aegis, 2FAS, Google Authenticator, Bitwarden…), add an account and enter this key:')}</p>
              <p className="font-mono text-[18px] font-semibold tracking-[0.12em] text-slate-100 break-all select-all">{spaced(setup.secret)}</p>
              <p>
                {t('Sur ce téléphone, tu peux aussi ', 'On this phone, you can also ')}
                <a href={setup.uri} className="focus-ring underline underline-offset-2 text-slate-100">{t('l’ouvrir directement dans l’appli', 'open it directly in the app')}</a>.
              </p>
            </div>
            <label className="grid gap-1 text-[13.5px] text-slate-300" htmlFor="totp-enable-code">
              {t('2. Saisis le code à six chiffres qu’elle affiche :', '2. Enter the six-digit code it shows:')}
              <input id="totp-enable-code" className={`${fieldClass} font-mono tracking-[0.3em] w-40`} inputMode="numeric" pattern="[0-9 ]*" maxLength={7} required autoComplete="one-time-code" value={code} onChange={(event) => setCode(event.target.value)} />
            </label>
            <div><button type="submit" className={buttonClass} disabled={busy}>{t('Confirmer', 'Confirm')}</button></div>
          </form>
        )}

        {enabled && !removing && (
          <button type="button" className={buttonClass} onClick={() => setRemoving(true)}>
            {t('Désactiver…', 'Turn off…')}
          </button>
        )}

        {enabled && removing && (
          <form
            className="grid gap-3 max-w-xl"
            onSubmit={(event) => {
              event.preventDefault();
              void post({ action: 'disable', password, code }).then((json) => {
                if (json && json.enabled === false) {
                  setEnabled(false);
                  setRemoving(false);
                  setCode('');
                  setPassword('');
                }
              });
            }}
          >
            <p className="text-[13.5px] text-slate-300">{t('La désactiver coupe aussi le pilotage à distance. Il faut ton mot de passe et un code en cours.', 'Turning it off also disables remote control. Your password and a current code are required.')}</p>
            <label className="grid gap-1 text-[13.5px] text-slate-300" htmlFor="totp-off-password">
              {t('Mot de passe', 'Password')}
              <input id="totp-off-password" className={`${fieldClass} max-w-xs`} type="password" required autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} />
            </label>
            <label className="grid gap-1 text-[13.5px] text-slate-300" htmlFor="totp-off-code">
              {t('Code à six chiffres', 'Six-digit code')}
              <input id="totp-off-code" className={`${fieldClass} font-mono tracking-[0.3em] w-40`} inputMode="numeric" pattern="[0-9 ]*" maxLength={7} required autoComplete="one-time-code" value={code} onChange={(event) => setCode(event.target.value)} />
            </label>
            <div className="flex gap-2">
              <button type="submit" className={buttonClass} disabled={busy}>{t('Désactiver', 'Turn off')}</button>
              <button type="button" className={buttonClass} onClick={() => setRemoving(false)}>{t('Annuler', 'Cancel')}</button>
            </div>
          </form>
        )}
      </div>
    </SettingSection>
  );
}
