/**
 * Confirmation de l'adresse e-mail, sur le serveur central.
 *
 * Le lien reçu à l'inscription mène ici (`/verify?token=…`) : la page envoie
 * le jeton au serveur et dit si l'adresse est confirmée.
 */
import Head from 'next/head';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { useEffect, useState } from 'react';
import { useT } from '@/lib/i18n';

export default function VerifyPage() {
  const t = useT();
  const router = useRouter();
  const token = typeof router.query.token === 'string' ? router.query.token : '';
  const [result, setState] = useState<'pending' | 'done' | 'error'>('pending');
  // Sans jeton dans l'adresse, il n'y a rien a confirmer : c'est une erreur d'emblee.
  const state = router.isReady && !token ? 'error' : result;
  const [error, setError] = useState('');

  useEffect(() => {
    if (!router.isReady || !token) return;
    let alive = true;
    void fetch('/api/auth/verify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    })
      .then(async (res) => {
        const json = await res.json().catch(() => ({})) as { error?: string };
        if (!alive) return;
        if (res.ok) {
          setState('done');
        } else {
          setError(json.error || '');
          setState('error');
        }
      })
      .catch(() => { if (alive) setState('error'); });
    return () => { alive = false; };
  }, [router.isReady, token]);

  const title = t('Confirmer mon adresse · FindMyMiners', 'Confirm my address · FindMyMiners');

  return (
    <>
      <Head><title>{title}</title></Head>
      <main style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: 16, background: 'var(--background)' }}>
        <div style={{ width: '100%', maxWidth: 420, display: 'grid', gap: 16, padding: 24, borderRadius: 8, border: '1px solid var(--border-2)', background: 'var(--surface)', color: 'var(--foreground)' }}>
          <h1 style={{ margin: 0, fontSize: 22, fontWeight: 600, color: 'var(--text-strong)' }}>
            {t('Adresse e-mail', 'Email address')}
          </h1>
          <p role="status" style={{ margin: 0, fontSize: 15, lineHeight: 1.5 }}>
            {state === 'pending' && t('Confirmation en cours…', 'Confirming…')}
            {state === 'done' && t('Ton adresse est confirmée. Tu peux fermer cette page ou ouvrir l’application.', 'Your address is confirmed. You can close this page or open the app.')}
            {state === 'error' && (error || t('Lien invalide ou expiré. Connecte-toi, puis demande un nouveau lien depuis le bandeau en haut de l’application.', 'Invalid or expired link. Sign in, then ask for a new link from the banner at the top of the app.'))}
          </p>
          <Link href={state === 'done' ? '/dashboard' : '/login'} className="focus-ring" style={{ minHeight: 44, display: 'grid', placeItems: 'center', color: 'var(--text-strong)', fontSize: 14, textDecoration: 'underline', textUnderlineOffset: 3 }}>
            {state === 'done' ? t('Ouvrir l’application', 'Open the app') : t('Aller à la connexion', 'Go to sign in')}
          </Link>
        </div>
      </main>
    </>
  );
}
