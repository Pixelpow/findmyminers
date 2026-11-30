/**
 * Connexion et création de compte, sur le serveur central.
 *
 * L'appli de la maison n'a pas de compte et n'arrive jamais ici. Sur le
 * serveur central, toute page renvoie vers cet écran tant que personne n'est
 * connecté (components/Layout). Le code du second facteur n'est demandé que si
 * le compte l'a activé : le serveur le dit par `code: 'totp_required'`.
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

export default function LoginPage() {
  const t = useT();
  const router = useRouter();
  const [mode, setMode] = useState<'login' | 'signup'>('login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [totp, setTotp] = useState('');
  const [needsTotp, setNeedsTotp] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const res = await fetch(mode === 'login' ? '/api/auth/login' : '/api/auth/signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(mode === 'login' ? { email, password, totp: needsTotp ? totp : undefined } : { name, email, password }),
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok) {
        void router.replace('/dashboard');
        return;
      }
      if (json.code === 'totp_required') {
        setNeedsTotp(true);
        return;
      }
      if (json.code === 'totp_invalid') setTotp('');
      setError(json.error || t('Connexion impossible.', 'Sign-in failed.'));
    } catch {
      setError(t('Serveur injoignable.', 'Server unreachable.'));
    } finally {
      setBusy(false);
    }
  };

  const signup = mode === 'signup';
  return (
    <>
      <Head><title>{signup ? t('Créer un compte · FindMyMiners', 'Create an account · FindMyMiners') : t('Connexion · FindMyMiners', 'Sign in · FindMyMiners')}</title></Head>
      <main className="fmm-root" style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: 16, background: 'var(--background)', color: 'var(--foreground)', fontFamily: 'var(--font-inter), system-ui, sans-serif' }}>
        <form onSubmit={submit} style={{ width: '100%', maxWidth: 400, display: 'grid', gap: 18, padding: 28, background: 'var(--background-elevated)', border: '1px solid var(--border-1)', borderRadius: 4 }}>
          <div>
            <div style={{ fontWeight: 700, fontSize: 20, color: 'var(--text-strong)' }}>FindMyMiners</div>
            <h1 style={{ margin: '14px 0 0', fontSize: 28, fontWeight: 700, color: 'var(--text-strong)', letterSpacing: '-0.01em' }}>
              {signup ? t('Créer un compte', 'Create an account') : t('Connexion', 'Sign in')}
            </h1>
            <p style={{ margin: '8px 0 0', fontSize: 14, color: 'var(--muted)' }}>
              {signup
                ? t('Ton compte te servira à consulter ta flotte hors de chez toi.', 'Your account lets you check your fleet away from home.')
                : t('Pour consulter ta flotte hors de chez toi.', 'To check your fleet away from home.')}
            </p>
          </div>

          {signup && (
            <label style={labelStyle} htmlFor="login-name">
              {t('Ton nom', 'Your name')}
              <input id="login-name" style={fieldStyle} autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} />
            </label>
          )}
          <label style={labelStyle} htmlFor="login-email">
            {t('Adresse e-mail', 'Email address')}
            <input id="login-email" style={fieldStyle} type="email" required autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} />
          </label>
          <label style={labelStyle} htmlFor="login-password">
            {t('Mot de passe', 'Password')}
            <input id="login-password" style={fieldStyle} type="password" required minLength={signup ? 10 : undefined} autoComplete={signup ? 'new-password' : 'current-password'} value={password} onChange={(e) => setPassword(e.target.value)} />
            {signup && <span style={{ fontSize: 13, color: 'var(--muted)' }}>{t('10 caractères au moins.', 'At least 10 characters.')}</span>}
          </label>
          {needsTotp && !signup && (
            <label style={labelStyle} htmlFor="login-totp">
              {t('Code de ton appli d’authentification, ou code de secours', 'Code from your authenticator app, or a backup code')}
              <input id="login-totp" style={{ ...fieldStyle, fontFamily: 'var(--font-jb-mono), ui-monospace, monospace', letterSpacing: '0.15em', fontSize: 20 }} maxLength={12} required autoFocus autoComplete="one-time-code" value={totp} onChange={(e) => setTotp(e.target.value)} />
            </label>
          )}

          {error && <p role="alert" style={{ margin: 0, fontSize: 14, color: 'var(--accent-strong)' }}>{error}</p>}

          <button type="submit" disabled={busy} className="focus-ring" style={{ minHeight: 48, border: 0, borderRadius: 4, background: 'var(--accent)', color: '#FFFFFF', fontSize: 16, fontWeight: 600, cursor: 'pointer', opacity: busy ? 0.6 : 1 }}>
            {signup ? t('Créer mon compte', 'Create my account') : t('Se connecter', 'Sign in')}
          </button>
          {!signup && (
            <Link href="/reset" className="focus-ring" style={{ minHeight: 44, display: 'grid', placeItems: 'center', color: 'var(--text-strong)', fontSize: 14, textDecoration: 'underline', textUnderlineOffset: 3 }}>
              {t('Mot de passe oublié ?', 'Forgot your password?')}
            </Link>
          )}
          <button
            type="button"
            className="focus-ring"
            onClick={() => { setMode(signup ? 'login' : 'signup'); setError(''); setNeedsTotp(false); }}
            style={{ minHeight: 44, border: 0, background: 'transparent', color: 'var(--text-strong)', fontSize: 14, textDecoration: 'underline', textUnderlineOffset: 3, cursor: 'pointer' }}
          >
            {signup ? t('J’ai déjà un compte', 'I already have an account') : t('Créer un compte', 'Create an account')}
          </button>
        </form>
      </main>
    </>
  );
}
