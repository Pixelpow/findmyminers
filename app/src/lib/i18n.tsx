/**
 * i18n minimaliste, sans dépendance.
 *
 * - `useT()` renvoie `t(fr, en)` qui choisit la langue active.
 * - Langue du navigateur par défaut (anglais sinon) ; bouton FR/EN pour basculer.
 *   Avant le montage (rendu serveur), le français.
 * - La préférence est mémorisée dans le navigateur (localStorage).
 *
 * Usage :  const t = useT();  <h1>{t('Tableau de bord', 'Dashboard')}</h1>
 */
import { createContext, Fragment, useCallback, useContext, useEffect, useState } from 'react';
import { setNumberLocale } from '@/lib/format';

export type Lang = 'en' | 'fr';

type LangCtx = {
  lang: Lang;
  setLang: (l: Lang) => void;
  t: (fr: string, en: string) => string;
};

const Ctx = createContext<LangCtx>({
  lang: 'en',
  setLang: () => {},
  t: (_fr, en) => en,
});

export function LangProvider({ children }: { children: React.ReactNode }) {
  // Français côté serveur ET au premier rendu client (pas de mismatch) :
  // l'appli est livrée en français (<html lang="fr">). En anglais, chaque
  // chargement affichait la page en anglais puis la redessinait en français.
  const [lang, setLangState] = useState<Lang>('fr');
  // Les nombres suivent la langue : virgule en français, point en anglais.
  setNumberLocale(lang);

  useEffect(() => {
    // Rendu serveur + premier rendu client = 'fr' (pas de mismatch d'hydratation) ;
    // on lit la préférence sauvegardée seulement après le montage.
    // Sans choix enregistré, on suit la langue du navigateur : un
    // utilisateur francophone n'a pas à chercher le bouton FR.
    let next: Lang = navigator.language?.toLowerCase().startsWith('fr') ? 'fr' : 'en';
    try {
      const saved = localStorage.getItem('fmm_lang');
      if (saved === 'fr' || saved === 'en') next = saved;
    } catch { /* ignore */ }
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLangState(next);
  }, []);

  useEffect(() => {
    if (typeof document !== 'undefined') document.documentElement.lang = lang;
  }, [lang]);

  const setLang = useCallback((l: Lang) => {
    setLangState(l);
    try { localStorage.setItem('fmm_lang', l); } catch { /* ignore */ }
  }, []);

  const t = useCallback((fr: string, en: string) => (lang === 'fr' ? fr : en), [lang]);

  return <Ctx.Provider value={{ lang, setLang, t }}><Fragment key={lang}>{children}</Fragment></Ctx.Provider>;
}

export const useLang = () => useContext(Ctx);
export const useT = () => useContext(Ctx).t;
