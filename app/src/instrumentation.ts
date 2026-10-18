/**
 * Point d'entree appele une fois par Next.js au demarrage du serveur.
 * Lance la boucle serveur (alertes et automatismes, navigateur ferme compris).
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== 'nodejs') return;
  // Pas pendant `next build` : seulement quand le serveur sert vraiment.
  if (process.env.NEXT_PHASE === 'phase-production-build') return;
  const { startBackgroundLoop } = await import('./server/background-loop');
  startBackgroundLoop();
}
