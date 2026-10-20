import { Html, Head, Main, NextScript } from "next/document";
import { DEFAULT_THEME, THEMES, THEME_BOOT_SCRIPT } from "@/lib/theme";

export default function Document() {
  return (
    <Html lang="fr" data-theme={DEFAULT_THEME}>
      <Head>
        {/* Pose le thème mémorisé avant le premier affichage : sans ça, un
            thème clair clignoterait en sombre au chargement. */}
        <script dangerouslySetInnerHTML={{ __html: THEME_BOOT_SCRIPT }} />
        <link rel="manifest" href="/manifest.webmanifest" />
        {/* iOS ignore les .ico : il lui faut un PNG de 180 px. */}
        <link rel="apple-touch-icon" href="/apple-touch-icon.png" />
        <meta name="theme-color" content={THEMES.find((theme) => theme.id === DEFAULT_THEME)?.chrome ?? "#0D0D0D"} />
        <meta name="mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-capable" content="yes" />
        <meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
      </Head>
      <body className="antialiased">
        <Main />
        <NextScript />
      </body>
    </Html>
  );
}
