# Structure du projet — Controle Production

Ouvrez le projet dans VS Code : double-cliquez **`Controle Production.code-workspace`** (ou `code .` dans le dossier).
VS Code propose alors d'installer les extensions recommandées : acceptez (« Install All »).

```
Controle Production/
├── Lancer.bat …                  ▶ double-clic : démarrer l'application (et ses variantes réseau / démarrage auto)
├── Controle Production.code-workspace   ▶ double-clic : ouvrir le projet dans VS Code
├── README.md · CHANGELOG.md      mode d'emploi · historique des versions
├── package.json                  commandes npm (dev, build, pm2:…) et dépendances
├── vite.config.ts · tsconfig.json · .prettierrc   configuration (build, TypeScript, formatage)
├── ecosystem.config.cjs          configuration PM2 (serveur permanent)
├── index.html                    page HTML de départ (charge src/main.tsx)
│
├── server/                       ── SERVEUR (Node.js) : données, comptes, réseau ──
│   ├── index.mjs                 point d'entrée : démarre le serveur HTTP (port 5173)
│   ├── config.mjs                réglages : PORT, HOST, emplacement de la base
│   ├── database.mjs              base SQLite : tables et requêtes
│   ├── auth.mjs                  connexion, sessions, mots de passe, administration des comptes
│   ├── api.mjs                   routes /api : projets, rapports, réglages, images + droits et espaces
│   ├── tanks.mjs                 routes /api/tanks : réservoirs (calculés par src/core), liens, historique
│   ├── audit.mjs                 historique des modifications (qui, quand, valeur d'avant)
│   ├── events.mjs                mises à jour en direct (/api/events)
│   ├── history.mjs               routes /api/audit (historique, restauration) et /api/backups
│   ├── backup.mjs                sauvegarde automatique quotidienne (Sauvegardes/auto, 14 conservées)
│   ├── static.mjs                envoie l'application construite (dist/) au navigateur
│   └── http.mjs                  petites fonctions utilitaires (réponses, lecture des requêtes)
│
├── src/                          ── APPLICATION (React + TypeScript), ce que l'on voit à l'écran ──
│   ├── main.tsx                  démarrage
│   ├── Root.tsx                  connexion : page de login, puis l'application avec les droits du compte
│   ├── App.tsx                   cadre : en-tête, onglets Rapports / Avancement / Administration, icône Photos à gauche
│   ├── index.css                 thème (couleurs du logo, fond, styles généraux)
│   │
│   ├── core/                     ★ NOYAU DE CALCUL PARTAGÉ (navigateur + serveur) — chaque calcul n'existe qu'ici
│   │   ├── index.ts              point d'entrée (tout le noyau)
│   │   ├── dates.ts              dates, semaines ISO, textes de dates
│   │   ├── activities.ts         lignes d'activité : statut, métiers par personne, en attente ↔ activités
│   │   ├── manpower.ts           effectif automatique, heures, heures cumulées
│   │   ├── weight.ts             poids des repères, poids travaillé par jour
│   │   ├── progress.ts           étapes d'atelier, statut des réservoirs, avancement pondéré, étape d'une ligne
│   │   ├── tanks.ts              identité unique des réservoirs, association des sources, chiffres par réservoir
│   │   └── merge.ts              fusion de deux versions d'un rapport enregistrées en même temps
│   │
│   ├── shared/                   éléments communs à toute l'application
│   │   ├── nav.ts                liens entre les pages (ouvrir un réservoir, un rapport…)
│   │   ├── live.ts               connexion en direct (modifications des autres personnes)
│   │   ├── ui.tsx                boutons, champs, fenêtres, icônes, notifications
│   │   ├── Brand.tsx             logo « ›X » et bandeau rouge / bleu
│   │   ├── db.ts                 accès aux données (serveur SQLite, ou navigateur sans serveur)
│   │   ├── utils.ts              fonctions diverses (dates, identifiants…)
│   │   └── StorageTransfer.tsx   transfert unique navigateur → base SQLite
│   │
│   └── features/                 une fonctionnalité = un dossier
│       ├── account/              comptes et accès
│       │   ├── auth.ts           rôles, droits, appels /api/auth et /api/accounts
│       │   ├── LoginScreen.tsx   page de connexion / création du compte administrateur
│       │   ├── AdminPage.tsx     page Administration + « changer mon mot de passe »
│       │   ├── BackupModal.tsx   fenêtre Sauvegarde / restauration
│       │   ├── HistoryPanel.tsx  historique des modifications, version d'avant, sauvegardes automatiques
│       │   └── backup.ts         création et lecture du fichier .zip de sauvegarde
│       │
│       ├── spaces/               espaces de données (KHALID, NAJIB…) et listes d'équipements
│       │   ├── useUsers.ts       liste des espaces, espace ouvert
│       │   ├── UsersUI.tsx       choix de l'espace, menu du compte, fenêtre « Données »
│       │   ├── projectList.ts    listes d'équipements de départ (PAP, SMP, PAT…, CHEMITECS…)
│       │   └── importList.ts     import d'une liste d'équipements (Excel / CSV / texte)
│       │
│       ├── photos/               onglet Photos : annotation des photos de chantier
│       │   ├── types.ts          structure d'un projet photo et du style d'annotation
│       │   ├── useProject.ts     projet ouvert, ajout / enregistrement des photos
│       │   ├── render.ts         dessin du texte sur la photo (modèles 1 et 2)
│       │   ├── images.ts         lecture, redimensionnement, miniatures
│       │   ├── exporter.ts       export des photos annotées (fichiers ou .zip)
│       │   ├── defaults.ts       style par défaut (couleurs, polices…)
│       │   ├── useTaskLibrary.ts bibliothèque de tâches
│       │   └── *.tsx             panneaux : Projet, Style, Export, Galerie, Aperçu, Détails, fenêtres
│       │
│       ├── reports/              onglet Rapports : rapport journalier
│       │   ├── ReportsApp.tsx    barre de la semaine, onglets, boutons Excel, Paramètres
│       │   ├── DayView.tsx       rapport du jour (effectif, activités, en attente, photos…)
│       │   ├── WeekViews.tsx     vues Semaine et Effectif & heures
│       │   ├── MonthView.tsx     vue Mois : 4 semaines côte à côte (calcul : src/core/monthly.ts)
│       │   ├── WeightView.tsx    vue Poids travaillé
│       │   ├── RepPicker.tsx     choix des repères dans la nomenclature (quantité, hors nomenclature)
│       │   ├── PhotoEditor.tsx   annotation d'une photo du rapport
│       │   ├── ImportModal.tsx   import des fichiers « Daily Report …xlsx »
│       │   ├── excelImport.ts    lecture des Daily Report (anciens et nouveaux modèles)
│       │   ├── excelExport.ts    création du fichier Excel (mise en page du modèle 25-11)
│       │   ├── logic.ts          valeurs par défaut, nouveau rapport ; ré-exporte le noyau src/core
│       │   ├── photos.ts         photos des rapports (stockage, rendu, miniatures)
│       │   ├── useReports.ts     chargement / enregistrement automatique des rapports
│       │   ├── types.ts          structure d'un rapport
│       │   └── ui.tsx            petits composants des rapports
│       │
│       ├── tanks/                onglet Réservoirs : fiche par réservoir (toutes les sources réunies)
│       │   ├── TanksPage.tsx     liste, fiche réservoir, liens à vérifier (administrateur)
│       │   ├── TankDiagram.tsx   schéma 2D du réservoir coloré par étape
│       │   └── api.ts            appels /api/tanks
│       │
│       └── progress/             onglet Avancement : fichiers de suivi hebdomadaires
│           ├── engine.ts         moteur de formules Excel (lecture des cellules, SUMIFS recalculés)
│           ├── reader.ts         lecture d'un fichier de suivi .xlsm (SUPERVISOR, feuilles réservoir, WELDING, contrôles)
│           ├── parse.ts          types d'un fichier de suivi, outils de lecture du classeur
│           ├── nomenclature.ts   nomenclatures (repères, quantités, poids) des réservoirs
│           ├── charts.tsx        graphiques de la page
│           └── ProgressPage.tsx  la page (indicateurs, courbe, étapes, analyse Excel, tableau, fiche réservoir)
│
├── public/favicon.svg            icône de l'onglet du navigateur
├── tests/                        tests automatiques : npm test (node:test, aucune dépendance)
│   ├── core-vs-2.6.0.test.ts     le noyau donne exactement les chiffres de la v2.6.0 sur les vraies données
│   ├── core-rules.test.ts        règles métier sur des cas simples
│   ├── excel-reader.test.ts      moteur de formules et vrais fichiers W48 / W2
│   ├── workflows.test.ts         parcours complets sur un vrai serveur (base temporaire) : production, historique, droits
│   ├── multiuser.test.ts         deux personnes sur le même rapport, direct, heures, restauration, sauvegarde
│   ├── helpers.ts                lecture SEULE de la base (CP_DB) et des fichiers .xlsm (CP_XLSM_DIR)
│   └── reference/                copie figée du code v2.6.0 (référence des tests — ne pas modifier)
├── scripts/                      outils : reset-password.mjs, pm2-autostart.vbs
├── docs/STRUCTURE.md             ce document
├── docs/HOSTING.md               publication sur votre domaine (tunnel Cloudflare)
├── docs/AUDIT-ET-PLAN.md         audit, carte des dépendances, plan d'intégration par phases
├── archive/prototype-v2/         ancienne maquette (référence, non utilisée)
│
├── data/annotator.db             ⚠ LES DONNÉES (base SQLite) — ne pas supprimer, non versionné
├── Sauvegardes/                  copies de sauvegarde — non versionné
├── dist/                         application construite (générée par npm run build) — masqué
├── logs/                         journaux PM2 — masqué
└── node_modules/                 bibliothèques installées par npm — masqué
```

## Travailler sur le code

| Je veux… | Dans VS Code |
|---|---|
| Voir mes modifications en direct | **Terminal → Exécuter la tâche → « 1. Développement »**, puis ouvrir http://localhost:5174 (connexion avec votre compte habituel). Chaque enregistrement de fichier recharge la page. |
| Vérifier qu'il n'y a pas d'erreur | Tâche **« 2. Vérifier le code »** (les erreurs s'affichent dans l'onglet *Problèmes*). |
| Mettre la nouvelle version en service pour tout le monde | **Ctrl+Shift+B** (tâche « 3. Mettre en production ») : construit et relance le serveur PM2 (port 5173). |
| Suivre le serveur | Tâche « 4. Journal du serveur ». |
| Déboguer avec des points d'arrêt | **F5** → « Déboguer l'application (Edge) ». |
| Regarder la base de données | Clic sur `data/annotator.db` (extension SQLite Viewer, lecture seule). |

> ⚠ En développement (port 5174), l'application utilise **les vraies données** du serveur : une modification faite à l'écran est enregistrée pour de bon.
> Le code modifié n'est visible par les autres (port 5173) qu'après « Mettre en production ».

## Où modifier quoi ?

| Changement | Fichier |
|---|---|
| Couleurs du thème | `src/index.css` (bloc `@theme`) |
| Logo de l'application | `src/shared/Brand.tsx` et `public/favicon.svg` |
| Onglets et en-tête | `src/App.tsx` |
| Textes et règles des rôles | `src/features/account/AdminPage.tsx` (écran) et `server/api.mjs` (droits réels) |
| Liste des métiers, phases, projets par défaut | `src/features/reports/logic.ts` |
| Une règle de calcul (statut, heures, poids, avancement) | `src/core/` — puis `npm test` |
| Mise en page de l'Excel exporté | `src/features/reports/excelExport.ts` |
| Lecture des anciens Daily Report | `src/features/reports/excelImport.ts` |
| Calculs de l'avancement (étapes, statuts) | `src/core/progress.ts` ; lecture Excel : `src/features/progress/reader.ts` |
| Listes d'équipements de départ | `src/features/spaces/projectList.ts` |
| Texte dessiné sur les photos | `src/features/photos/render.ts` |
| Port, emplacement de la base | `server/config.mjs` (ou variables PORT / DB) |
