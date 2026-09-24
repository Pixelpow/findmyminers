import type React from 'react';

/**
 * Cartes des pages encore en styles inline (paramètres, découverte, détail
 * mineur). Alignées sur le système findmyblock : fond quasi plat, bord net,
 * angle de 3 px, aucune ombre portée — mêmes valeurs que `.nova-glass`.
 */
export function appCardStyle(radius = 3, padding = '20px'): React.CSSProperties {
  return {
    background: 'var(--card-bg)',
    border: '1px solid var(--card-border)',
    borderRadius: radius > 8 ? 3 : radius,
    padding,
    boxShadow: 'none',
    backdropFilter: 'blur(10px)',
    transition: 'border-color 0.2s ease, background-color 0.2s ease',
  };
}

/** Carte principale d'une page : même matière, un peu plus d'air. */
export function heroCardStyle(radius = 3, padding = '26px'): React.CSSProperties {
  return {
    ...appCardStyle(radius, padding),
    position: 'relative',
    overflow: 'hidden',
  };
}

/** Voile d'ambiance des cartes principales (à rendre en enfant). */
export const heroGlowStyle: React.CSSProperties = {
  position: 'absolute',
  inset: 0,
  background: 'radial-gradient(circle at top left, rgba(255,138,38,0.07), transparent 30%)',
  pointerEvents: 'none',
};
