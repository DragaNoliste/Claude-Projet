# Rapport : Planning, Suivi projet et Vue 3D

Branche : `feature/planning-3d` (dossier de travail `Controle-Production-planning3d`). Rien n'est fusionné, rien n'est en production, rien n'est poussé.

## Ce qui est fait
**A. Planning (type Primavera)** : onglet « Planning ». Structure Projet → Réservoir → Activités. Liens FS/SS/FF/SF avec décalage, chemin critique, marges, référence (baseline), date d'état, replanification du reste. Gantt SVG (WBS repliable, colonnes au choix, zoom jour/semaine/mois, barres prévu/réel/référence, liens, chemin critique en rouge, jalons, ligne « aujourd'hui », déplacement à la souris). Histogramme d'effectif prévu contre réel. Confirmation des dates réelles (« À confirmer », historique, compteur). Export Excel (Planning, Effectif, Historique). Stockage local SQLite via `server/schedule.mjs`.

**B. Suivi projet** : courbe en S prévu/réel/référence, activités en retard, jalons des 4 semaines, fin prévue contre contrat (rouge si en retard), effectif, repères livrés, activités à confirmer. Sans argent.

**C. Vue 3D** : bouton « Vue 3D » dans la fiche réservoir. Modèle paramétrique, repères liés automatiquement aux éléments, correction par l'admin (« Fiche géométrie et liaison »). Animation par dates de livraison réelles (apparition glissée contour rouge puis acier, fantômes filaires, couleur d'étape pour la fabrication), lecture/pause, recommencer, frise des semaines cliquable, caméra auto qui s'arrête quand on tourne, coupe, étiquettes, filtre par étape, mode Prévision (plan du Planning), HUD (projet, repère, semaine, % livré au poids, repères livrés/total, étape en cours). Respecte `prefers-reduced-motion`.

**Thème clair / sombre** (d'après la vidéo de référence) : bouton rond soleil/lune en haut à droite. Mêmes couleurs (marine et rouge-orangé), cartes arrondies en verre translucide, onglets en pilules, fond dégradé. Le choix est gardé dans le navigateur ; la première visite suit le réglage du système. Fichiers : `src/index.css`, `src/shared/theme.tsx`, `src/main.tsx`, `src/App.tsx`. La scène 3D reste sombre dans les deux thèmes. Captures : `theme-clair.jpg`, `theme-sombre.jpg`. Pas fait : le rail d'icônes à gauche de la vidéo (la navigation reste en haut).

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
