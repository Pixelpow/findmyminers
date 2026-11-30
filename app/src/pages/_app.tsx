import "@/styles/globals.css";
import "@/styles/theme-releve.css";
import type { AppProps } from "next/app";
import { useEffect, useCallback } from "react";
import { useRouter } from "next/router";
import { Inter, JetBrains_Mono, Space_Grotesk, Space_Mono, Sora, Roboto_Mono, Barlow, Barlow_Condensed, IBM_Plex_Sans } from "next/font/google";
import Layout from "@/components/Layout";
import ToastProvider from "@/components/ToastProvider";
import ErrorBoundary from "@/components/ErrorBoundary";
import { LangProvider } from "@/lib/i18n";
import { ThemeProvider } from "@/lib/theme";
import { MotionConfig } from "framer-motion";

// Polices du thème Forge. L'Observatoire, thème par défaut, les remplace
// toutes par Plex : préchargées, elles étaient téléchargées pour rien à
// chaque première visite. Le navigateur ne prend que celles du thème affiché.
const inter = Inter({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-inter',
  preload: false,
});

const jetbrainsMono = JetBrains_Mono({
  subsets: ['latin'],
  weight: ['400', '500', '600', '700'],
  variable: '--font-jb-mono',
  preload: false,
});

// Titres du thème Relevé, le thème par défaut.
const spaceGrotesk = Space_Grotesk({ subsets: ['latin'], weight: ['500', '600', '700'], variable: '--font-space-grotesk', preload: false });

// Police des tableaux — reprise de findmyblock.xyz.
const spaceMono = Space_Mono({
  subsets: ['latin'],
  weight: ['400', '700'],
  variable: '--font-space-mono',
  preload: false,
});

// Polices des thèmes Mempool et Titane : pas de préchargement, le
// navigateur ne télécharge que celles du thème affiché.
const sora = Sora({ subsets: ['latin'], weight: ['400', '500', '600', '700'], variable: '--font-sora', preload: false });
const robotoMono = Roboto_Mono({ subsets: ['latin'], weight: ['400', '500'], variable: '--font-roboto-mono', preload: false });
const barlow = Barlow({ subsets: ['latin'], weight: ['400', '500', '600'], variable: '--font-barlow', preload: false });
const barlowCondensed = Barlow_Condensed({ subsets: ['latin'], weight: ['500', '600'], variable: '--font-barlow-condensed', preload: false });
// Police du thème Observatoire, le thème par défaut : préchargée.
const plex = IBM_Plex_Sans({ subsets: ['latin'], weight: ['400', '500', '600', '700'], variable: '--font-plex' });

// Pages that use the new Layout sidebar
const LAYOUT_PAGES = ['/miners', '/pools', '/dashboard', '/temperatures', '/advisor', '/settings', '/alerts', '/discover', '/records', '/overclock', '/automation'];

// Keyboard shortcut page map (1-based) — l'ordre du menu, puis « + Ajouter »
const SHORTCUT_PAGES = ['/dashboard', '/temperatures', '/overclock', '/pools', '/automation', '/alerts', '/discover'];

export default function App({ Component, pageProps }: AppProps) {
  const router = useRouter();
  const useLayout = LAYOUT_PAGES.some((p) => router.pathname === p || router.pathname.startsWith(p + '/'));

  useEffect(() => {
    if (typeof window === 'undefined' || !('serviceWorker' in navigator)) {
      return;
    }

    navigator.serviceWorker.register('/sw.js').catch(() => {
      // Keep registration failure silent in dev/self-hosted environments.
    });
  }, []);

  // Global keyboard shortcuts
  const handleKeyboard = useCallback((event: KeyboardEvent) => {
    const target = event.target as HTMLElement;
    const isInput = target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable;

    // Ctrl+K → focus search (if any search input on the page)
    if ((event.ctrlKey || event.metaKey) && event.key === 'k') {
      event.preventDefault();
      const searchInput = document.querySelector<HTMLInputElement>('input[placeholder*="Search"], input[placeholder*="search"], input[placeholder*="Recherch"], input[placeholder*="recherch"]');
      if (searchInput) searchInput.focus();
      return;
    }

    // Esc → close modals (blur active element / click overlay)
    if (event.key === 'Escape') {
      if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
      const overlay = document.querySelector<HTMLElement>('[data-modal-overlay]');
      if (overlay) overlay.click();
      return;
    }

    // Only process shortcuts when not in an input
    if (isInput) return;

    // ? → aide des raccourcis
    if (event.key === '?') {
      window.dispatchEvent(new CustomEvent('app:shortcuts'));
      return;
    }

    // R → refresh page data (dispatch custom event that pages can listen to)
    if (event.key === 'r' || event.key === 'R') {
      window.dispatchEvent(new CustomEvent('app:refresh'));
      return;
    }

    // Number keys 1-8 → navigate to page
    const num = parseInt(event.key, 10);
    if (num >= 1 && num <= SHORTCUT_PAGES.length) {
      router.push(SHORTCUT_PAGES[num - 1]);
    }
  }, [router]);

  useEffect(() => {
    window.addEventListener('keydown', handleKeyboard);
    return () => window.removeEventListener('keydown', handleKeyboard);
  }, [handleKeyboard]);

  // Clé de transition : le chemin sans la query. Changer d'onglet (?tab=…)
  // ne doit ni rejouer l'animation d'entrée ni remonter la page, ce qui
  // relançait toutes ses requêtes.
  const pageKey = router.asPath.split('?')[0];

  // `fmm-root` : c'est sur cet élément que les thèmes remplacent les polices
  // (les variables next/font y sont définies).
  const fontClasses = `fmm-root ${inter.variable} ${jetbrainsMono.variable} ${spaceMono.variable} ${sora.variable} ${robotoMono.variable} ${barlow.variable} ${barlowCondensed.variable} ${plex.variable} ${spaceGrotesk.variable}`;

  if (useLayout) {
    return (
      <div className={fontClasses}>
        {/* « user » : les animations framer-motion se coupent d'elles-mêmes
            quand le système demande de réduire les animations. */}
        <MotionConfig reducedMotion="user">
        <ThemeProvider>
        <LangProvider>
          <ToastProvider>
            <Layout>
              <ErrorBoundary>
                <div key={pageKey} className="page-transition-enter">
                  <Component {...pageProps} />
                </div>
              </ErrorBoundary>
            </Layout>
          </ToastProvider>
        </LangProvider>
        </ThemeProvider>
        </MotionConfig>
      </div>
    );
  }

  return (
    <div className={fontClasses}>
      <LangProvider>
        <ToastProvider>
          <ErrorBoundary>
            <Component {...pageProps} />
          </ErrorBoundary>
        </ToastProvider>
      </LangProvider>
    </div>
  );
}
