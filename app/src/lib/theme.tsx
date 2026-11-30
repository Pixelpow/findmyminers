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

export type ThemeId = 'releve' | 'releve-nuit' | 'observatoire' | 'mempool' | 'titane' | 'forge';

export const DEFAULT_THEME: ThemeId = 'releve';
export const THEME_STORAGE_KEY = 'fmm_theme';
/**
 * Revision du theme par defaut. Le Releve remplace l'Observatoire : chaque
 * appareil y passe une fois, meme s'il avait memorise un autre theme ; son
 * choix suivant est ensuite respecte.
 */
const THEME_REVISION_KEY = 'fmm_theme_rev';
const THEME_REVISION = '3';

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
    id: 'releve',
    label: 'Relevé',
    desc: 'Clair, façon instrument de mesure : chiffres en chasse fixe, un seul orange, bleu pour ce qui tourne, noir pour ce qui est tombé.',
    descEn: 'Light, like a measuring instrument: monospaced figures, a single orange, blue for what runs, black for what is down.',
    swatches: ['#F2F3EF', '#FFFFFF', '#14171A', '#B93A08'],
    chrome: '#FFFFFF',
  },
  {
    id: 'releve-nuit',
    label: 'Relevé nuit',
    desc: 'Le même instrument, dans le noir : fond anthracite, chiffres clairs, orange et bleu éclaircis.',
    descEn: 'The same instrument in the dark: charcoal ground, light figures, brighter orange and blue.',
    swatches: ['#0F1113', '#171A1D', '#F2F3EF', '#FF8A4C'],
    chrome: '#171A1D',
  },
  {
    id: 'observatoire',
    label: 'Observatoire',
    desc: 'Graphite sobre et données en bleu, menu en haut : un poste de supervision où les chiffres passent d’abord.',
    descEn: 'Quiet graphite with data in blue and a top menu: a monitoring desk where the numbers come first.',
    swatches: ['#0D0D0D', '#1A1A19', '#F0EFEC', '#3987E5'],
    chrome: '#0D0D0D',
  },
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

/**
 * Mode automatique du theme Releve : clair le jour, sombre la nuit, d'apres le
 * reglage du systeme (prefers-color-scheme). Actif tant que l'on n'a pas
 * choisi un mode a la main ; « 0 » le coupe.
 */
export const THEME_AUTO_KEY = 'fmm_theme_auto';
const isReleve = (theme: ThemeId) => theme === 'releve' || theme === 'releve-nuit';
const DARK_QUERY = '(prefers-color-scheme: dark)';

type ThemeCtx = {
  theme: ThemeId;
  /** Choix a la main : coupe le mode automatique. */
  setTheme: (theme: ThemeId) => void;
  /** Le theme Releve suit-il le systeme ? */
  auto: boolean;
  setAuto: (auto: boolean) => void;
};

const Ctx = createContext<ThemeCtx>({ theme: DEFAULT_THEME, setTheme: () => {}, auto: true, setAuto: () => {} });

function applyToDocument(theme: ThemeId) {
  document.documentElement.setAttribute('data-theme', theme);
  const chrome = THEMES.find((entry) => entry.id === theme)?.chrome;
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (meta && chrome) meta.content = chrome;
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [theme, setThemeState] = useState<ThemeId>(DEFAULT_THEME);
  const [auto, setAutoState] = useState(true);

  useEffect(() => {
    // Le script de _document a déjà posé l'attribut : on s'aligne dessus.
    const current = document.documentElement.getAttribute('data-theme');
    const resolved = isThemeId(current) ? current : DEFAULT_THEME;
    applyToDocument(resolved);
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setThemeState(resolved);
    try { setAutoState(localStorage.getItem(THEME_AUTO_KEY) !== '0'); } catch { /* ignore */ }
  }, []);

  // Mode automatique : le theme Releve suit le systeme, tout de suite et a
  // chaque bascule jour / nuit.
  useEffect(() => {
    if (!auto || !isReleve(theme) || typeof window.matchMedia !== 'function') return;
    const query = window.matchMedia(DARK_QUERY);
    const follow = () => {
      const next: ThemeId = query.matches ? 'releve-nuit' : 'releve';
      setThemeState(next);
      applyToDocument(next);
      try { localStorage.setItem(THEME_STORAGE_KEY, next); } catch { /* ignore */ }
    };
    follow();
    query.addEventListener('change', follow);
    return () => query.removeEventListener('change', follow);
  }, [auto, theme]);

  const setAuto = useCallback((next: boolean) => {
    setAutoState(next);
    try { localStorage.setItem(THEME_AUTO_KEY, next ? '1' : '0'); } catch { /* ignore */ }
  }, []);

  const setTheme = useCallback((next: ThemeId) => {
    setAuto(false);
    setThemeState(next);
    applyToDocument(next);
    try { localStorage.setItem(THEME_STORAGE_KEY, next); } catch { /* ignore */ }
  }, [setAuto]);

  return <Ctx.Provider value={{ theme, setTheme, auto, setAuto }}>{children}</Ctx.Provider>;
}

export const useTheme = () => useContext(Ctx);

/**
 * Script exécuté avant l'hydratation (voir _document.tsx) : lit le choix
 * mémorisé et pose `data-theme`, sans attendre React. Au premier passage
 * d'une nouvelle révision, il remet le thème par défaut.
 */
export const THEME_BOOT_SCRIPT = `(function(){var t='${DEFAULT_THEME}',ok=${JSON.stringify(THEMES.map((theme) => theme.id))};try{if(localStorage.getItem('${THEME_REVISION_KEY}')!=='${THEME_REVISION}'){localStorage.setItem('${THEME_REVISION_KEY}','${THEME_REVISION}');localStorage.setItem('${THEME_STORAGE_KEY}',t);}var s=localStorage.getItem('${THEME_STORAGE_KEY}');if(ok.indexOf(s)>=0)t=s;if((t==='releve'||t==='releve-nuit')&&localStorage.getItem('${THEME_AUTO_KEY}')!=='0'&&window.matchMedia)t=window.matchMedia('${DARK_QUERY}').matches?'releve-nuit':'releve';}catch(e){}document.documentElement.setAttribute('data-theme',t);})();`;
