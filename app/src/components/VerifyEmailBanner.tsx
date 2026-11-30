/**
 * Bandeau « confirme ton adresse e-mail », en tête de toutes les pages tant
 * que le lien reçu à l'inscription n'a pas été ouvert.
 *
 * Absent en mode local (pas de compte) : la réponse de /api/auth/me n'y porte
 * pas le champ `emailVerified`.
 */
import { useEffect, useState } from 'react';
import { useT } from '@/lib/i18n';

type Me = { user?: { email?: string; emailVerified?: boolean } };

export default function VerifyEmailBanner() {
  const t = useT();
  const [me, setMe] = useState<Me | null>(null);
  const [state, setState] = useState<'idle' | 'busy' | 'sent' | 'logged' | 'error'>('idle');

  useEffect(() => {
    void fetch('/api/auth/me').then(async (res) => { if (res.ok) setMe(await res.json()); }).catch(() => {});
  }, []);

  if (me?.user?.emailVerified !== false) return null;

  const resend = async () => {
    setState('busy');
    try {
      const res = await fetch('/api/auth/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ resend: true }),
      });
      const json = await res.json().catch(() => ({})) as { sent?: boolean; alreadyVerified?: boolean };
      if (!res.ok) throw new Error('resend failed');
      if (json.alreadyVerified) {
        setMe({ user: { ...me.user, emailVerified: true } });
        return;
      }
      // Sans service d'envoi configuré, le lien est écrit dans le journal du serveur.
      setState(json.sent ? 'sent' : 'logged');
    } catch {
      setState('error');
    }
  };

  return (
    <section role="status" className="nova-glass border border-amber-500/35 px-5 py-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-[13.5px] text-slate-100">
        <span className="shrink-0 font-mono text-[11px] font-semibold px-1.5 py-0.5 rounded border bg-amber-500/10 text-amber-400 border-amber-500/20">{t('E-MAIL', 'EMAIL')}</span>
        <span className="flex-1 min-w-[14rem]">
          {state === 'sent'
            ? t(`Lien renvoyé à ${me.user.email}. Pense à regarder dans les indésirables.`, `Link sent again to ${me.user.email}. Check your spam folder too.`)
            : state === 'logged'
              ? t('Ce serveur n’a pas de service d’envoi d’e-mails : le lien est écrit dans son journal. Demande-le à la personne qui l’héberge.', 'This server has no email service: the link is written in its log. Ask the person who hosts it.')
              : state === 'error'
                ? t('Envoi impossible pour l’instant. Réessaie dans quelques minutes.', 'Could not send right now. Try again in a few minutes.')
                : t(`Confirme ton adresse ${me.user.email} : ouvre le lien reçu à l’inscription. Sans cela, un mot de passe oublié ne pourra pas t’être renvoyé en confiance.`, `Confirm your address ${me.user.email}: open the link you received when signing up. Without it, a forgotten password cannot be safely sent back to you.`)}
        </span>
        {state !== 'sent' && state !== 'logged' && (
          <button type="button" disabled={state === 'busy'} onClick={() => void resend()} className="focus-ring shrink-0 inline-flex items-center min-h-9 px-3 rounded border border-white/20 text-[12.5px] font-medium hover:bg-white/[0.06] disabled:opacity-60">
            {t('Renvoyer le lien', 'Send the link again')}
          </button>
        )}
      </div>
    </section>
  );
}
