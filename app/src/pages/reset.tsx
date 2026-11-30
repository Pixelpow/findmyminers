/**
 * Mot de passe oublié, sur le serveur central.
 *
 * Sans jeton dans l'adresse : on demande l'e-mail, et un lien est envoyé.
 * Avec le jeton du lien (`/reset?token=…`) : on choisit le nouveau mot de
 * passe. Le message affiché après la demande est le même que l'adresse ait
 * un compte ou non.
 */
import Head from 'next/head';
import Link from 'next/link';
import { useRouter } from 'next/router';
import { useState } from 'react';
import { useT } from '@/lib/i18n';

const fieldStyle: React.CSSProperties = {
  width: '100%', minHeight: 46, padding: '0 12px', boxSizing: 'border-box', borderRadius: 4,
  border: '1px solid var(--border-2)', background: 'var(--background-elevated)', color: 'var(--text-strong)', fontSize: 16,
};
const labelStyle: React.CSSProperties = { display: 'grid', gap: 6, fontSize: 14, color: 'var(--foreground)' };

export default function ResetPage() {
  const t = useT();
  const router = useRouter();
  const token = typeof router.query.token === 'string' ? router.query.token : '';
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [done, setDone] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const res = await fetch(token ? '/api/auth/reset' : '/api/auth/forgot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(token ? { token, password } : { email }),
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok) setDone(true);
      else setError(json.error || t('Opération impossible.', 'Operation failed.'));
    } catch {
      setError(t('Serveur injoignable.', 'Server unreachable.'));
    } finally {
      setBusy(false);
    }
  };

  const title = token ? t('Nouveau mot de passe', 'New password') : t('Mot de passe oublié', 'Forgot password');
  return (
    <>
      <Head><title>{`${title} · FindMyMiners`}</title></Head>
      <main className="fmm-root" style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: 16, background: 'var(--background)', color: 'var(--foreground)', fontFamily: 'var(--font-inter), system-ui, sans-serif' }}>
        <form onSubmit={submit} style={{ width: '100%', maxWidth: 400, display: 'grid', gap: 18, padding: 28, background: 'var(--background-elevated)', border: '1px solid var(--border-1)', borderRadius: 4 }}>
          <div>
            <div style={{ fontWeight: 700, fontSize: 20, color: 'var(--text-strong)' }}>FindMyMiners</div>
            <h1 style={{ margin: '14px 0 0', fontSize: 28, fontWeight: 700, color: 'var(--text-strong)', letterSpacing: '-0.01em' }}>{title}</h1>
          </div>

          {done ? (
            <p role="status" style={{ margin: 0, fontSize: 15, lineHeight: 1.5 }}>
              {token
                ? t('Ton mot de passe est changé, et toutes tes sessions ont été fermées. Tu peux te connecter.', 'Your password is changed and all your sessions were closed. You can sign in.')
                : t('Si un compte existe pour cette adresse, un lien vient de lui être envoyé. Il est valable 30 minutes.', 'If an account exists for this address, a link was just sent to it. It is valid for 30 minutes.')}
            </p>
          ) : token ? (
            <label style={labelStyle} htmlFor="reset-password">
              {t('Nouveau mot de passe', 'New password')}
              <input id="reset-password" style={fieldStyle} type="password" required minLength={10} autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />
              <span style={{ fontSize: 13, color: 'var(--muted)' }}>{t('10 caractères au moins.', 'At least 10 characters.')}</span>
            </label>
          ) : (
            <label style={labelStyle} htmlFor="reset-email">
              {t('Adresse e-mail du compte', 'Account email address')}
              <input id="reset-email" style={fieldStyle} type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
            </label>
          )}

          {error && <p role="alert" style={{ margin: 0, fontSize: 14, color: 'var(--accent-strong)' }}>{error}</p>}

          {!done && (
            <button type="submit" disabled={busy} className="focus-ring" style={{ minHeight: 48, border: 0, borderRadius: 4, background: 'var(--accent)', color: '#FFFFFF', fontSize: 16, fontWeight: 600, cursor: 'pointer', opacity: busy ? 0.6 : 1 }}>
              {token ? t('Changer mon mot de passe', 'Change my password') : t('Recevoir le lien', 'Send me the link')}
            </button>
          )}
          <Link href="/login" className="focus-ring" style={{ minHeight: 44, display: 'grid', placeItems: 'center', color: 'var(--text-strong)', fontSize: 14, textDecoration: 'underline', textUnderlineOffset: 3 }}>
            {t('Retour à la connexion', 'Back to sign in')}
          </Link>
        </form>
      </main>
    </>
  );
}
