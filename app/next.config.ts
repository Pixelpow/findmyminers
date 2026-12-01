import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  /* config options here */
  reactCompiler: true,
  reactStrictMode: true,
  // Masque le logo/indicateur de dev Next.js (n'apparaît qu'en `next dev`).
  devIndicators: false,
  // Produce a self-contained server bundle for small Docker images.
  output: 'standalone',
  // Keep personal tooling and docs out of the standalone bundle
  // (they would otherwise be traced into Docker images / the Windows zip).
  outputFileTracingExcludes: {
    // 'data/**' est CRITIQUE : sans ça, next build embarque les données locales
    // (config, comptes, clés, télémétrie) dans le bundle standalone → fuite.
    '*': ['data/**'],
    // Next 16 compare ces cles au chemin de la route : sans celle-ci, data/
    // se retrouvait quand meme dans .next/standalone.
    '/*': ['./data/**', 'data/**'],
  },
  // Le traceur oublie ce dossier de Next, que le serveur charge pourtant au
  // demarrage (router-utils/filesystem) : sans lui, le zip Windows et l'image
  // Docker s'arretaient sur « Cannot find module get-metadata-route ».
  outputFileTracingIncludes: {
    '/*': ['./node_modules/next/dist/lib/metadata/**/*.js'],
  },
};

export default nextConfig;
