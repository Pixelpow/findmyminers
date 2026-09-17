# Modifications du 17 septembre 2026

Session de re-thème et de restructuration, inspirée de findmyblock.xyz.

## Thème

Palette chaude reprise du pool : fond `#050505`, texte os (`#f2eae0` → `#8b827a`),
cuivre `#c58050` pour les micro-libellés, orange `#ff8a26`, or (`#f0c67a`) réservé
aux valeurs de difficulté. La rampe `slate-*` de Tailwind est remappée en chaud
dans `globals.css`, donc toutes les pages suivent sans modification individuelle.

Cartes aplaties : fond `rgba(255,255,255,0.02)`, bord net `rgba(255,255,255,0.14)`,
angle de 3 px, plus d'ombre portée ni de flou lourd. `appCardStyle` (styles inline)
a reçu les mêmes valeurs, ce qui aligne d'un coup les pages Paramètres, Découverte
et Détail mineur.

Nouvelles primitives dans `globals.css` : `.kicker`, `.kicker-sm`, `.num-hero`,
`.panel-title`. Space Mono chargé pour les cellules de tableau.

## Structure

Menu en trois groupes (Surveiller / Piloter / Analyser). Alertes entre au menu avec
son badge `recentAlerts`, jusque-là calculé mais jamais affiché. L'automatisation
sort des réglages vers une entrée Piloter (`/settings?tab=automation`).

`/profitability` devient une redirection serveur. `/discover`, qui n'avait plus
aucun lien entrant, est de nouveau atteignable depuis l'état vide du tableau de bord.

Le filtre du tableau passe d'un bouton cyclique à trois segments visibles. Le détail
mineur perd son plafond de largeur de 980 px.

Fenêtre d'aide des raccourcis clavier sur la touche `?`.

## Corrections

`format.ts` : les séparateurs de nombres ne dépendent plus de la locale du
navigateur — point décimal partout, comme sur le pool. Le doublon de `formatDiff`
qui traînait dans `miners/[id].tsx` est supprimé au profit du formateur partagé.

`nova-ui.tsx` : l'échelle des sparklines était forcée à zéro, ce qui transformait
une flotte stable (21,1 → 21,2 TH/s) en aplat orange. Elle est maintenant relative
à l'amplitude de la série.

`types/node-sqlite.d.ts` : rétablit les génériques sur `all()` et `get()` de
`node:sqlite`, que `@types/node` 22 déclare sans paramètre de type.

## Tarifs d'électricité

Nouveau sélecteur dans Paramètres › Préférences, alimenté par `lib/energy-tariffs.ts`.
Grille TRV du 1er août 2026, prix TTC 6 kVA. Le module calcule la moyenne
réellement payée sur une année de fonctionnement continu :

| Offre | Moyenne 24/7 |
| --- | --- |
| EDF Tarif Bleu — Base | 0,2001 € |
| EDF Tarif Bleu — HP/HC | 0,1958 € |
| EDF Tempo — en continu | 0,1815 € |
| EDF Tempo — arrêt les jours rouges | 0,1585 € |

Un champ de remise en pourcentage couvre les offres de marché indexées sur le TRV.
À la révision de février 2027, seules les valeurs `eurKwh` du module sont à mettre à jour.

## Bandeau

L'indicateur « MAINNET SYNCHRONISÉ » est retiré. Seul l'état anormal
(« SERVEUR HORS LIGNE ») s'affiche encore.

## Reste à faire

Les onglets de `/settings` à aligner sur les pilules du détail mineur, les états
vides par page, une vraie page `/miners` avec actions groupées, et la vue mobile
en cartes.
