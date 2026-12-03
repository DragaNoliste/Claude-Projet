# Rapport : Planning, Suivi projet et Vue 3D

Branche : `feature/planning-3d` (dossier de travail `Controle-Production-planning3d`). Rien n'est fusionné, rien n'est en production, rien n'est poussé.

## Ce qui est fait
**A. Planning (type Primavera)** : onglet « Planning ». Structure Projet → Réservoir → Activités. Liens FS/SS/FF/SF avec décalage, chemin critique, marges, référence (baseline), date d'état, replanification du reste. Gantt SVG (WBS repliable, colonnes au choix, zoom jour/semaine/mois, barres prévu/réel/référence, liens, chemin critique en rouge, jalons, ligne « aujourd'hui », déplacement à la souris). Histogramme d'effectif prévu contre réel. Confirmation des dates réelles (« À confirmer », historique, compteur). Export Excel (Planning, Effectif, Historique). Stockage local SQLite via `server/schedule.mjs`.

**B. Suivi projet** : courbe en S prévu/réel/référence, activités en retard, jalons des 4 semaines, fin prévue contre contrat (rouge si en retard), effectif, repères livrés, activités à confirmer. Sans argent.

**C. Vue 3D** : bouton « Vue 3D » dans la fiche réservoir. Modèle paramétrique, repères liés automatiquement aux éléments, correction par l'admin (« Fiche géométrie et liaison »). Animation par dates de livraison réelles (apparition glissée contour rouge puis acier, fantômes filaires, couleur d'étape pour la fabrication), lecture/pause, recommencer, frise des semaines cliquable, caméra auto qui s'arrête quand on tourne, coupe, étiquettes, filtre par étape, mode Prévision (plan du Planning), HUD (projet, repère, semaine, % livré au poids, repères livrés/total, étape en cours). Respecte `prefers-reduced-motion`.

**Thème clair / sombre** (d'après la vidéo de référence) : bouton rond soleil/lune en haut à droite. Mêmes couleurs (marine et rouge-orangé), cartes arrondies en verre translucide, onglets en pilules, fond dégradé. Le choix est gardé dans le navigateur ; la première visite suit le réglage du système. Fichiers : `src/index.css`, `src/shared/theme.tsx`, `src/main.tsx`, `src/App.tsx`. La scène 3D reste sombre dans les deux thèmes. Captures : `theme-clair.jpg`, `theme-sombre.jpg`. Pas fait : le rail d'icônes à gauche de la vidéo (la navigation reste en haut).

## Refonte « Émeraude » + 3D d'avancement (dernière session)
**Style** : tout le thème est dans **un seul fichier**, `src/theme.css` (palette émeraude `--accent #10b981`, fond quasi noir, verre, rayon, police Manrope). Pour changer la palette : modifier les variables en haut de ce fichier (bloc `:root` pour le sombre, `html[data-theme="light"]` pour le clair), rien d'autre. Nouveautés : rail d'icônes flottant à gauche (écrans ≥ 768 px, onglets en haut sur petit écran), barre du haut en verre (fil d'Ariane, recherche Ctrl/⌘ K qui saute vers n'importe quelle page, pastille « Live », bouton thème, cloche avec le nombre de dates à confirmer du Planning, compte), cartes en verre, onglets soulignés, composants `.kpi`, `.meter`, `.chip`, `.toggle`, `.btn-glow`, animation d'entrée des pages (respecte `prefers-reduced-motion`). Le thème clair/sombre est conservé. Fichiers : `src/theme.css`, `src/index.css`, `src/shared/Shell.tsx`, `src/App.tsx`, `src/main.tsx`, `package.json` (police `@fontsource-variable/manrope`). Captures : `emeraude-sombre.jpg`, `emeraude-clair.jpg`.

**3D** : une couleur unique par pièce, quatre états (LIVRÉ / PARTIEL / MANQUE / À VENIR) calculés avec les dates du Planning et l'avancement (MANQUE = non livré et date prévue dépassée ou pas de date), légende cliquable, axes et repères, fantômes et repères « manquants » avec étiquettes, panneau d'avancement avec graphique hebdomadaire, barre d'outils (focus/isoler les manquants, vues, coupe, étiquettes), lecture/pause/pas/vitesse, frise de livraisons et curseur, légende « Livraison n° k », export WebM de l'animation. Fichiers : `src/core/tank3d.ts`, `src/features/tank3d/scene.ts`, `src/features/tank3d/Tank3DView.tsx`, tests dans `tests/tank3d.test.ts`.

**Charger de nouveaux PDF et Excel** : la page « Avancement » (bouton « Importer les fichiers de suivi ») lit les classeurs Excel hebdomadaires ; le 3D et le Planning se mettent à jour tout seuls.

**Pas fait** : lecture des PDF de plans (aucun outil de lecture de PDF ici : les positions viennent du modèle paramétrique, corrigeable par l'admin) ; panneau d'import par glisser-déposer PDF + Excel avec résumé de correspondance (l'import Avancement existant reste la voie) ; l'export vidéo enregistre la scène seule, pas les textes autour.
## Ce qui reste
- Import MS Project XML / Primavera XER : à faire.
- Plan calé sur la date de début réelle du projet (voir « Limite connue » dans `DECISIONS-PLANNING-3D.md`).
- Essai sur tablette réelle non fait (contrôles OrbitControls tactiles prévus).

## Vérifications
- `npm run typecheck` : OK. `npm run build` : OK. `npm test` : tout passe, sauf 4 tests qui comparent l'application au classeur Excel W48 (`part-progress-w48`, `cloud-backup`). Ils échouent aussi sur le dossier principal sans mes changements : le classeur `Suivi_DAvancement_PAP-W48-Rev03.xlsm` a été modifié aujourd'hui à 17:31. `core-vs-2.6.0` passe.
- Navigateur (127.0.0.1:5181, base de développement) : pas d'erreur dans la console ; Gantt, Suivi projet et Vue 3D vérifiés. Captures dans `docs/captures-planning-3d/` (gantt.jpg, suivi-projet.jpg, vue-3d.jpg).
- Les processus des ports 5180 et 5181 sont arrêtés.

## Essayer (dans le dossier `Controle-Production-planning3d`)
Terminal 1 (serveur de développement, base de développement) :
```powershell
$env:PORT=5180; $env:HOST='127.0.0.1'; $env:DB='data\annotator-dev.db'; node server/index.mjs
```
Terminal 2 (interface) :
```powershell
$env:API_TARGET='http://127.0.0.1:5180'; $env:VITE_PORT=5181; npm.cmd run dev
```
Puis ouvrir http://127.0.0.1:5181. Ne jamais utiliser le port 5173 (vrai serveur).

## Revenir en arrière
```powershell
git checkout avant-planning-3d
```
Sauvegarde de la base : `Sauvegardes/annotator-avant-planning-3d.db`. Le vrai fichier `data/annotator.db` n'a pas été touché.

## Fusionner plus tard (par vous, pas par moi)
Depuis le dossier principal : `git merge feature/planning-3d`, puis `npm test` et `npm run build`. Fichiers partagés modifiés (ajouts minimes) : `src/App.tsx`, `server/api.mjs`, `vite.config.ts`, `src/features/tanks/TanksPage.tsx`, `package.json` (dépendance `three`).

## Ligne proposée pour `CHANGELOG.md`
`## 2.13.0 — Planning type Primavera (Gantt, chemin critique, confirmation), page Suivi projet, Vue 3D du réservoir animée par les dates de livraison.`
(2.12.0 est réservée au tableau de bord de l'autre session.)
