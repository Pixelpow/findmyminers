/**
 * Thème visuel, choisi par appareil comme la langue.
 *
 * Le thème vit dans l'attribut `data-theme` de <html> : globals.css y
 * redéfinit les variables de couleur, les palettes Tailwind et les polices.
 * Un script de _document.tsx le pose avant le premier affichage, pour qu'un
 * thème clair ne clignote pas en sombre au chargement ; ce contexte ne fait
 * que le lire et le changer.
 */
import { createContext, useCallback, useContext, useEffect, useState } from 'react';

export type ThemeId = 'mempool' | 'titane' | 'forge';

export const DEFAULT_THEME: ThemeId = 'mempool';
export const THEME_STORAGE_KEY = 'fmm_theme';

export type ThemeMeta = {
  id: ThemeId;
  label: string;
  desc: string;
  descEn: string;
  /** Fond, panneau, texte, accent : l'aperçu du sélecteur. */
  swatches: [string, string, string, string];
  /** Couleur de la barre du navigateur sur mobile. */
  chrome: string;
};

export const THEMES: ThemeMeta[] = [
  {
    id: 'mempool',
    label: 'Mempool',
    desc: 'Bleu nuit d’explorateur de blocs et orange Bitcoin, chaque mineur dessiné comme un bloc.',
    descEn: 'Block-explorer midnight blue and Bitcoin orange, each miner drawn as a block.',
    swatches: ['#0E1126', '#151933', '#F2F3FB', '#F7931A'],
    chrome: '#0E1126',
  },
  {
    id: 'titane',
    label: 'Titane',
    desc: 'Clair, acier brossé et LED, aux couleurs officielles de Bitcoin : orange, gris, blanc.',
    descEn: 'Light, brushed steel and LEDs, in Bitcoin’s official colours: orange, grey, white.',
    swatches: ['#DEDEDE', '#F7F7F7', '#4D4D4D', '#F7931A'],
    chrome: '#DEDEDE',
  },
  {
    id: 'forge',
    label: 'Forge',
    desc: 'L’interface d’origine : noir chaud, orange et cuivre.',
    descEn: 'The original look: warm black, orange and copper.',
    swatches: ['#050505', '#141210', '#D6CEC6', '#FF8A26'],
    chrome: '#09090B',
  },
];

const isThemeId = (value: unknown): value is ThemeId => THEMES.some((theme) => theme.id === value);

type ThemeCtx = { theme: ThemeId; setTheme: (theme: ThemeId) => void };

const Ctx = createContext<ThemeCtx>({ theme: DEFAULT_THEME, setTheme: () => {} });

function applyToDocument(theme: ThemeId) {
  document.documentElement.setAttribute('data-theme', theme);
  const chrome = THEMES.find((entry) => entry.id === theme)?.chrome;
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (meta && chrome) meta.content = chrome;
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [theme, setThemeState] = useState<ThemeId>(DEFAULT_THEME);

  useEffect(() => {
    // Le script de _document a déjà posé l'attribut : on s'aligne dessus.
    const current = document.documentElement.getAttribute('data-theme');
    const resolved = isThemeId(current) ? current : DEFAULT_THEME;
    applyToDocument(resolved);
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setThemeState(resolved);
  }, []);

  const setTheme = useCallback((next: ThemeId) => {
    setThemeState(next);
    applyToDocument(next);
    try { localStorage.setItem(THEME_STORAGE_KEY, next); } catch { /* ignore */ }
  }, []);

  return <Ctx.Provider value={{ theme, setTheme }}>{children}</Ctx.Provider>;
}

export const useTheme = () => useContext(Ctx);

/**
 * Script exécuté avant l'hydratation (voir _document.tsx) : lit le choix
 * mémorisé et pose `data-theme`, sans attendre React.
 */
export const THEME_BOOT_SCRIPT = `(function(){var t='${DEFAULT_THEME}';try{var s=localStorage.getItem('${THEME_STORAGE_KEY}');if(s==='mempool'||s==='titane'||s==='forge')t=s;}catch(e){}document.documentElement.setAttribute('data-theme',t);})();`;
