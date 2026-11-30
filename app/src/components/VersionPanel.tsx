/**
 * Paramètres › Version.
 *
 * Dit quelle version est installée et s'il en existe une plus récente. Sur le
 * serveur central, un administrateur (ADMIN_EMAILS) y publie les versions :
 * toutes les applis reliées l'afficheront à leur prochaine vérification.
 */
import { useCallback, useEffect, useState } from 'react';
import { Info } from 'lucide-react';
import { SettingSection } from '@/components/ui';
import { useT } from '@/lib/i18n';
import { useToast } from '@/components/ToastProvider';

type Release = { version: string; notes: string; url: string; publishedAt: number };
type Status = {
  version: string;
  canPublish?: boolean;
  update?: { updateAvailable: boolean; latest: Release | null; checkedAt: number | null };
};

const fieldClass = 'ui-input focus-ring w-full min-h-10 px-3 rounded border text-[14px]';
const buttonClass = 'focus-ring inline-flex items-center min-h-10 px-4 rounded border border-white/20 text-[13.5px] font-medium text-slate-100 hover:bg-white/[0.06] disabled:opacity-50';

export default function VersionPanel() {
  const t = useT();
  const { toast } = useToast();
  const [status, setStatus] = useState<Status | null>(null);
  const [busy, setBusy] = useState(false);
  const [version, setVersion] = useState('');
  const [notes, setNotes] = useState('');
  const [url, setUrl] = useState('');

  const load = useCallback(async (check = false) => {
    try {
      const res = await fetch(`/api/app/version${check ? '?check=1' : ''}`);
      if (res.ok) setStatus(await res.json());
    } catch { /* serveur injoignable : la rubrique reste vide */ }
  }, []);
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { void load(); }, [load]);

  const latest = status?.update?.latest ?? null;
  const available = Boolean(status?.update?.updateAvailable && latest);

  return (
    <SettingSection
      icon={Info}
      title={t('Version', 'Version')}
      description={available && latest
        ? t(`La version ${latest.version} est disponible. Rien ne s’installe tout seul : télécharge-la, puis remplace le dossier de l’appli.`, `Version ${latest.version} is available. Nothing installs by itself: download it, then replace the app folder.`)
        : status?.update?.checkedAt
          ? t('Cette installation est à jour.', 'This installation is up to date.')
          : t('La version de FindMyMiners installée sur ce serveur.', 'The FindMyMiners version installed on this server.')}
      aside={<span className="font-mono text-[13px] text-slate-100">{status ? `v${status.version}` : '—'}</span>}
    >
      <div className="mt-4 space-y-4">
        {available && latest && (
          <div className="space-y-3">
            {latest.notes && <p className="text-[13.5px] leading-relaxed text-slate-300 whitespace-pre-line max-w-[80ch]">{latest.notes}</p>}
            {latest.url && (
              <a href={latest.url} target="_blank" rel="noopener noreferrer" className={buttonClass}>
                {t(`Télécharger la ${latest.version}`, `Download ${latest.version}`)}
              </a>
            )}
          </div>
        )}
        <button type="button" className={buttonClass} disabled={busy} onClick={() => { setBusy(true); void load(true).finally(() => setBusy(false)); }}>
          {t('Vérifier maintenant', 'Check now')}
        </button>

        {status?.canPublish && (
          <form
            className="grid gap-3 max-w-xl pt-4 border-t border-white/10"
            onSubmit={(event) => {
              event.preventDefault();
              setBusy(true);
              void fetch('/api/app/latest', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ version, notes, url }) })
                .then(async (res) => {
                  const json = await res.json();
                  if (!res.ok) throw new Error(json.error || 'Erreur');
                  toast('success', t(`Version ${json.version} publiée`, `Version ${json.version} published`));
                  setVersion(''); setNotes(''); setUrl('');
                  await load(true);
                })
                .catch((error: unknown) => toast('error', error instanceof Error ? error.message : t('Publication impossible', 'Publishing failed')))
                .finally(() => setBusy(false));
            }}
          >
            <div>
              <h3 className="text-[15px] font-semibold text-slate-100">{t('Publier une version', 'Publish a version')}</h3>
              <p className="mt-1 text-[13.5px] text-slate-400">
                {t('Toutes les applis reliées à ce serveur afficheront l’avis à leur prochaine vérification (toutes les six heures).', 'Every app linked to this server will show the notice at its next check (every six hours).')}
                {latest ? t(` Dernière publiée : ${latest.version}.`, ` Last published: ${latest.version}.`) : ''}
              </p>
            </div>
            <label className="grid gap-1 text-[13px] text-slate-300" htmlFor="release-version">
              {t('Numéro de version', 'Version number')}
              <input id="release-version" className={`${fieldClass} font-mono max-w-[12rem]`} required placeholder="0.2.0" pattern="v?\d+(\.\d+){0,3}.*" value={version} onChange={(event) => setVersion(event.target.value)} />
            </label>
            <label className="grid gap-1 text-[13px] text-slate-300" htmlFor="release-notes">
              {t('Nouveautés (texte simple, une par ligne)', 'What’s new (plain text, one per line)')}
              <textarea id="release-notes" className={`${fieldClass} py-2`} rows={5} maxLength={4000} value={notes} onChange={(event) => setNotes(event.target.value)} />
            </label>
            <label className="grid gap-1 text-[13px] text-slate-300" htmlFor="release-url">
              {t('Lien de téléchargement (https://)', 'Download link (https://)')}
              <input id="release-url" className={fieldClass} type="url" placeholder="https://" value={url} onChange={(event) => setUrl(event.target.value)} />
            </label>
            <div><button type="submit" className={buttonClass} disabled={busy}>{t('Publier', 'Publish')}</button></div>
          </form>
        )}
      </div>
    </SettingSection>
  );
}
