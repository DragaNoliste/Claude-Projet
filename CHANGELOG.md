# Historique des versions

## 2.11.0 — 28/11/2026 (préparation à la publication sur internet)

- Cookie de session « Secure » à travers un tunnel / proxy HTTPS, en-têtes de sécurité.
- Blocage des essais de mot de passe par visiteur réel (et par compte après 50 échecs).
- Premier administrateur uniquement depuis le PC serveur ; aucune information sur la base sans connexion ; requêtes de connexion limitées en taille.
- Nouveaux mots de passe : 8 caractères minimum. Guide : docs/HOSTING.md.

## 2.10.0 — 27/11/2026

- **Rapports › Mois (4 sem.)** : les 4 semaines qui se terminent par la semaine choisie, côte à côte avec le total (jours saisis, effectif moyen, heures, activités et taux de réalisation, en attente, poids travaillé, livré selon les fichiers de suivi, HSE), graphiques par semaine et détail par projet. Un clic sur une semaine l’ouvre.

## 2.9.0 — 27/11/2026 (phase 4 : pilotage)

- **Nouveau module Pilotage** : par projet et par réservoir, livré réel (fichiers de suivi) / prévu (dates saisies), prévision de fin au rythme des 4 dernières semaines, retard, heures / budget, productivité (kg/h), heures et tonnes livrées par semaine.
- **Coûts main-d'œuvre** (administrateur et managers seulement) : taux horaire par métier, budget par projet, coût par réservoir et par kg, coût à terminaison. Aucun taux ni montant n'est codé en dur.
- **Planning d'un réservoir** dans sa fiche (dates prévues, budget d'heures).
- Tests : 57.

## 2.8.0 — 27/11/2026 (phase 3 : fiabilité et plusieurs utilisateurs)

- **Plus aucune modification perdue** : si deux personnes enregistrent le même rapport en même temps, les deux
  versions sont réunies ligne par ligne (message « modifié en même temps par … : ses modifications et les vôtres
  sont réunies ») ; même champ modifié des deux côtés : la dernière version gagne et l'autre reste dans l'historique.
- **En direct** : les modifications des autres personnes s'affichent sans recharger (rapport ouvert, Réservoirs,
  Avancement) ; indicateur « en direct » en bas de page.
- **Historique des modifications** : qui, quand, quoi (« avancement 75 → 85 % ») et la version d'avant ;
  page Administration et bouton « Historique » de chaque rapport (managers, administrateur). L'administrateur
  peut remettre une version précédente.
- **Sauvegarde automatique** quotidienne de la base dans Sauvegardes\auto (14 dernières conservées), visible dans
  la page Administration.
- Tests : 47 (dont deux personnes sur le même rapport, heures → semaine → réservoir).

## 2.7.0 — 26/11/2026 (phase 2 : intégration)

- **Nouveau module Réservoirs** : chaque réservoir des listes d'équipements réunit son suivi Excel (courbe par
  semaine, schéma 2D coloré par étape), les lignes des rapports de tous les espaces, les heures, le poids
  travaillé, la productivité (kg/h), la nomenclature (repères cités) et les photos.
- **Rapports ↔ fichier de suivi** : par semaine et par étape, tonnes gagnées dans l'Excel et lignes déclarées
  dans les rapports ; les écarts sont signalés. L'Excel reste la référence.
- **Liens entre les pages** : ligne de rapport → fiche réservoir, Avancement → fiche réservoir, fiche réservoir
  → rapport du jour.
- **Liens à vérifier (administrateur)** : ce que l'association automatique ne peut pas relier avec certitude
  (ex. « Product Acid Pumping TG01 », réservoir PAT) se relie en un choix, appliqué partout.
- **Historique des nomenclatures et fichiers de suivi** : la version précédente est conservée à chaque
  réimport (table kv_history).
- **Correction** : soudage par partie (virole, fond…) affiché à 0 % pour les réservoirs dont le soudage vient
  des feuilles WELDING ou est déduit.
- Tests : 37 (dont parcours complets sur un vrai serveur : saisie de production, historique, droits).

## 2.6.1 — 26/11/2026 (phase 1 : noyau de calcul partagé)

- **Noyau de calcul `src/core/`** : chaque calcul métier (statuts, effectif, heures, poids des repères, poids
  travaillé, avancement pondéré, dates) n'existe plus qu'à un seul endroit, utilisable par le navigateur et par
  le serveur (Node). Aucun changement visible : les pages utilisent les mêmes fonctions.
- **Tests automatiques** (`npm test`, 29 tests) : le noyau redonne exactement les chiffres de la v2.6.0 sur tous
  les rapports et fichiers de suivi réels ; règles métier ; lecture des vrais fichiers Excel W48 et W2.
- **Correction** du moteur de formules Excel : décalage des références placées après un nom de feuille dans les
  formules partagées. Les 12 semaines déjà importées sont inchangées (vérifié).

## 2.6.0 — 26/11/2026

- **Lecture des fichiers de suivi refaite (moteur de formules)** : les formules de la feuille SUPERVISOR
  (`SUMIFS(… lignes de pièces …)`) sont lues et recalculées à partir des lignes de pièces (SYNTHESE_DATA pour PAP,
  une feuille par réservoir pour PAT / SMP). Une ligne en erreur n'invalide plus tout le réservoir.
- **Erreurs Excel expliquées et contournées** :
  - PAP : la colonne « Soudage (kg) » de SYNTHESE_DATA pointe vers une colonne supprimée des feuilles des
    réservoirs (1 295 lignes #REF!). Le soudage est repris des feuilles WELDING (mètres soudés) ou déduit des
    étapes suivantes (CND, peinture, livraison), sans jamais dépasser l'assemblage.
  - Feuilles WELDING : le sous-total soudé de chaque réservoir s'arrêtait 28 lignes avant la fin du bloc
    (soudures de blindage jamais comptées). Recalculé ligne par ligne.
  - Statuts #REF! recalculés ; valeurs SUPERVISOR non à jour signalées.
  - Contrôles : réalisé supérieur au poids, poids manquant, soudure en avance sur l'assemblage.
- **Anciens fichiers sans SUPERVISOR** (semaines 2 à 4) lus directement depuis les feuilles des réservoirs. La
  semaine de chaque fichier est modifiable à l'import (« W2 » est une semaine projet).
- **Graphiques** : courbe d'avancement par semaine (survol avec infobulle), flux par étape en tonnes, poids par
  statut, livré par projet, tableau en carte de chaleur, fiche réservoir (détail Virole / Fond / Toit / Accessoires,
  jauge de soudure en mètres), activités par jour et par statut (Rapports › Semaine).
- **Photos** : n'est plus un onglet ; une icône sur le bord gauche de l'écran ouvre et ferme l'outil photo.
  L'application s'ouvre sur Rapports.

## 2.5.0 — 26/11/2026

- **Repères depuis la nomenclature** : sur chaque ligne d’activité, le bouton « Repères » ouvre la liste des pièces du réservoir
  (lue dans les fichiers de suivi : PAP 50 réservoirs / 2 236 repères, PAT 108, SMP 660) avec recherche, regroupement par partie
  et choix multiple. Le réservoir est trouvé à partir de l’équipement (code, nom ou n° de plan) ; sinon on le choisit.
- **Quantité par repère** : poids = poids unitaire (poids de la ligne de nomenclature ÷ sa quantité) × quantité choisie
  (1 par défaut, jusqu’à la quantité de la liste, ex. 1A COURS PLAT : 3 / 27 pce = 3,04 t). La Qté de la ligne suit ; avec un seul
  repère, taper la Qté de la ligne recalcule le poids.
- **Repère hors nomenclature** : un repère absent de la liste se tape à la main (repère, désignation, quantité) dans la fenêtre
  Repères. Il est noté dans les Observations (« Repère hors nomenclature : Z99 ×2 ») sans bloquer la ligne ; son poids n’est pas compté.
- **Poids des repères** affiché sur la ligne (ex. « ⚖ 6,56 t · 2 rep. ») — **non exporté** dans l’Excel.
- **Nouvel onglet « Poids travaillé »** (Rapports) : poids × progression du jour pour chaque ligne avec repères ; total du jour et
  de la semaine, meilleur jour, graphique par jour et sur 8 semaines, tableau par projet et par équipement, détail des lignes.
  Une ligne reprise le lendemain garde son identité : seule la progression gagnée est comptée (pas de double comptage).
- Les nomenclatures sont mises à jour à chaque import des fichiers de suivi (page Avancement, colonne « Nomenclature »).
- Message clair si le serveur est injoignable à la création d’un rapport.

## 2.4.0 — 26/11/2026

- **Main-d’œuvre par métier** : une ligne par métier avec son nombre (ex. SOUDEUR × 18) au lieu d’une liste par personne ;
  « + métier » pour en ajouter, NBR = total automatique. Texte Excel : « 18 SOUDEUR + 2 AIDE-SOUDEUR ». L’effectif automatique
  compte toujours chaque personne (plus de limite à 20).
- **Éléments en attente repris dans chaque nouveau rapport** (« Reprendre » et aussi « Rapport vierge »), avec le nombre de jours
  augmenté des jours écoulés depuis le rapport précédent (ex. 14 jours → 15 jours).
- **Photos des éléments en attente reprises** avec eux dans chaque nouveau rapport (même image stockée, pas de copie : une photo
  n’est effacée que lorsqu’aucun rapport ne l’utilise plus ; supprimer un rapport ne fait plus disparaître les photos des autres jours).
- **Statut d’un élément en attente** : liste « En attente / ▶ Démarrer » ; Démarrer le déplace dans les activités du jour (en cours).
- **Activité bloquée** : choisir « Bloqué » dans l’état déplace la ligne dans les éléments en attente (0 jour), photos et main-d’œuvre conservées.

## 2.3.0 — 25/11/2026

- **Nouveau nom : Controle Production** (titre de l’onglet, en-tête, page de connexion, sauvegardes, fichiers Excel, fenêtres de lancement).
  Les anciennes sauvegardes .zip restent compatibles.
- **Espaces de données par rôle** : Administrateur et Manager voient tous les espaces (KHALID, NAJIB… et ceux ajoutés plus tard),
  avec un sélecteur « Espace » dans la barre des Rapports. Un Utilisateur auquel un espace est attribué ne voit et ne modifie que
  cet espace (contrôlé par le serveur) ; la page Avancement reste commune à tous.
- **Nouvelle organisation du code** pour VS Code : `src/shared` + `src/features/{account,spaces,photos,reports,progress}`, serveur découpé
  dans `server/` (point d'entrée `server/index.mjs`), configuration VS Code (`.vscode/` : extensions, tâches, débogage), plan des
  dossiers dans `docs/STRUCTURE.md`. `npm run dev` tourne sur le port 5174 avec les données du serveur.

- **Comptes et mots de passe** : chaque personne a son identifiant et son mot de passe (stockés chiffrés — scrypt — dans la base
  SQLite). Au premier démarrage, le compte **administrateur** se crée sur le PC serveur (`http://localhost:5173`).
- **Rôles et droits** : Administrateur (tous les droits + gestion des accès), Manager (vue d’ensemble de l’avancement, tous les
  espaces), Utilisateur (consultation). Tout compte est en **lecture seule** tant que l’administrateur ne lui donne pas le droit
  « Modification ». Les droits sont vérifiés **par le serveur** (une modification hors interface est refusée).
- **Page Administration** : créer / désactiver / supprimer un compte, changer son rôle, son droit de modification, son espace de
  données, réinitialiser son mot de passe ; dernière connexion. « Changer mon mot de passe » dans le menu de chacun.
  Mot de passe administrateur oublié : `npm run reset-password -- <identifiant> <nouveau>` sur le PC serveur.
- **Page Avancement** : vue d’ensemble des fichiers de suivi hebdomadaires (`Suivi d’avancement …W48.xlsm`, feuille SUPERVISOR) —
  poids total, livré (t et %), évolution de la semaine, statut des réservoirs, avancement par étape (débitage → peinture,
  pondéré par le poids), points d’attention, contrôle des fichiers (erreurs `#REF!` signalées et ignorées), détail par réservoir
  avec filtres. Une semaine = un fichier par projet, historique conservé.
- **Nouveau thème** inspiré du logo : bleu marine profond, rouge-orangé, marque « ›X » ; en-tête adapté à toutes les largeurs d’écran.
- Corrections : miniatures de photos téléchargées une seule fois (au lieu de deux) ; console du navigateur sans erreur même en cas
  de mot de passe erroné.

## 2.2.0 — 25/11/2026

- **Base de données SQLite** (`data/annotator.db`) : `server.mjs` sert l'application et enregistre toutes les données
  (projets, rapports, utilisateurs, paramètres, photos) dans un fichier sur le PC — permanent et commun à tous les appareils du réseau.
  SQLite intégré à Node.js (aucune installation). Transfert en un clic des données déjà présentes dans le navigateur.
- **Phase** : liste déroulante sur chaque activité (Débitage, Assemblage, Soudage, Meulage, Peinture…) avec « + Ajouter une phase… » ;
  liste modifiable dans Paramètres ; remplie automatiquement à l'import Excel. Observations dans un champ séparé.
- **Excel** : éléments en attente en orange, avec leur propre ligne d'en-têtes (Équipement · Élément en attente · Opération prévue ·
  En attente depuis · Quantité · Statut · Situation / observations) ; **4 photos par ligne** (grandes, 4K).
- **Correction** : changer le projet après l'avoir choisi dans la liste (le texte est sélectionné au clic, la désignation
  n'est plus conservée à tort).
- Aucune erreur dans la console (les éléments absents ne sont plus signalés comme erreurs).
- PM2 et `Lancer.bat` utilisent le serveur SQLite.
- **Photos des éléments en attente repérées en orange** : dans l'Excel, légende « EN ATTENTE · … » sur fond orange et cadre
  orange ; dans l'application, cadre orange et badge « EN ATTENTE ».
- **Import de plusieurs fichiers Excel en une fois** (une semaine entière ou plusieurs semaines) avec aperçu par jour
  (activités, en attente, effectif, photos) ; lit aussi les **anciens modèles** (« Fiche d'avancement des projets journalier » :
  Poste, ACTIVITES TODAY, Pieces En Attente, PHOTOS DE RÉALISATION). Pour un fichier d'un seul jour, la date est prise dans
  le nom du fichier (les anciens fichiers gardaient souvent le nom de feuille et la date de la veille).
- **Utilisateur choisi par appareil** : chaque PC / téléphone du réseau garde son propre utilisateur, les données restent communes.

## 2.1.0 — 25/11/2026

- Bouton **Enregistrer** dans l'en-tête (et raccourci **Ctrl+S**), pour les photos et les rapports ; l'enregistrement automatique reste actif.
- **Photos Excel en 4K** (jusqu'à 3840 px, résolution d'origine conservée) et **plus grandes** : 2 photos par ligne par défaut,
  chaque photo sur 2 lignes (≈ 1210 × 910 px affichés). Réglable dans Paramètres : 2, 3 ou 4 photos par ligne.
- **Sauvegarde / restauration** (menu utilisateur, en haut à droite) : toutes les données — utilisateurs, projets photo,
  rapports, photos originales, listes et paramètres — dans un fichier `.zip`, réimportable (fusion, rien n'est supprimé).
- **Port fixe 5173** : les données étant liées à `http://localhost:5173`, l'application ne démarre plus sur un autre port
  (page vide). `Lancer.bat` ouvre l'application déjà lancée au lieu d'en démarrer une seconde.

## 2.0.0 — 25/11/2026 (Version 2 : rapports journaliers)

- Nouveau module **Rapports** (bouton Photos / Rapports en haut) : le rapport journalier d'avancement des travaux complet, au format du fichier « Daily Report ».
  - En-tête, synthèse des projets, **effectif** par métier × projet (matin / après-midi) avec **total des heures**, activités du jour par projet,
    éléments en attente, suite des travaux, problèmes, HSE, reportage photo, validation.
  - **Statut calculé automatiquement** à partir de l'avancement (100 % = terminé) : plus de #REF!.
  - Photos ajoutées sur chaque ligne d'activité, **annotées automatiquement** (Projet / Designation / Rep / Tache) ; ou reprises depuis un projet photo.
  - « Reprendre le rapport de la veille » : effectif + activités non terminées + éléments en attente (jours d'attente mis à jour).
- **Vue semaine** (ex. semaine 48) : toutes les activités de la semaine ou d'un jour, filtres, synthèse par équipement, suivi de chaque activité jour après jour.
- **Effectif & heures** : heures par jour, par projet, par métier, hommes-jours, heures cumulées ; heures par demi-journée réglables par projet.
- **Export Excel** du jour et de la semaine (une feuille par jour + RECAP_SEMAINE, RECAP_EFFECTIF, HISTORIQUE), photos incluses, sans formules.
- **Import des fichiers Excel existants** (feuilles datées), photos dans les cellules comprises.
- **Main-d'œuvre** : une liste déroulante de métier par personne (autant de cases que NBR).
- **Effectif automatique** depuis la main-d'œuvre des activités (SMP, PAP, PAT) ; chef d'atelier et contremaître = 1/1
  si le projet a une activité, sinon 0 ; MHS et MS saisis à la main. Interrupteur pour repasser en saisie manuelle.
- **Export Excel au design de la feuille « 25-11-2026 »** : logo, en-tête Arial bleu marine, cadres, effectif SMP · PAT · PAP · MHS · MS,
  % d'avancement coloré selon le statut, bande orange « éléments en attente », photos 4 par ligne, A3 paysage.
  Le logo est récupéré automatiquement à l'import d'un Daily Report (modifiable dans Paramètres).
- **Photos HD annotées automatiquement** : l'original est conservé ; Projet / Désignation / Repère / Tâche de la ligne d'activité
  sont dessinés à l'export en 2000 px. Éditeur d'annotation au clic sur une photo (valeurs remplaçables par photo),
  bouton « Annoter toutes les photos ».
- La Version 1 reste disponible (tag v1, branche version-1) et partage les mêmes données.

## 1.2.0 — 25/11/2026

- **Utilisateurs KHALID et NAJIB** : écran « Qui utilise l'application ? » au démarrage, changement d'utilisateur depuis l'en-tête.
  Chaque utilisateur a sa propre liste d'équipements, son format de texte et son historique de projets.
  - KHALID : liste PAP / SMP / PAT inchangée (Projet `PAP-M76AAR15`, Designation `Sump Tank`).
  - NAJIB : nouvelle liste CHEMITECS / MS HOPPERS / CALGON CARBON (Projet `CHEMITECS-5553`, Designation `Inter Acid Tower Train B - LEVEL 1`).
  - Ajout d'autres utilisateurs possible.
- **Import de liste** (bouton « Données ») : fichier Excel `.xlsx`, CSV / TXT, ou copier-coller depuis Excel, avec aperçu
  avant import, mode « Ajouter » (doublons ignorés) ou « Remplacer ». Export de la liste en CSV.
- **Format du texte réglable** par utilisateur : mots-clés `{groupe}`, `{no}`, `{nom}`, `{tag}`.
- Recherche : les nombres correspondent au début des mots (« level 3 » ne trouve plus « 5553 »).
- Les projets existants sont rattachés à KHALID.

## 1.1.0 — 24/11/2026

- **Liste déroulante des équipements** (PAP, SMP, PAT) pour le champ Projet, avec recherche (tag, n° ou nom du bac).
  Choisir un bac remplit **Projet** (ex. `PAP-M76AAR15`) et **Désignation** (ex. `Sump Tank`).
- Nouveau champ **Désignation** (projet et personnalisation par photo).
- **Deux modèles d'annotation** au choix, avec aperçu, dans les onglets Projet et Style :
  - **Modèle 1 — Cartouche** : bandeau encadré sous la photo.
  - **Modèle 2 — Texte sur photo** (recommandé, par défaut) : texte blanc centré
    `Projet / Designation / Rep / Tache`, avec ombre et contour.
- **Logo de l'entreprise** optionnel (coin et taille réglables), conservé lors du changement de modèle.
- Interrupteur **Afficher la date**.
- Les projets enregistrés avec la version 1.0 passent automatiquement au Modèle 2.

## 1.0.0 — 24/11/2026

- Première version : import par lot, glisser-déposer, aperçu en direct, saisie groupée,
  numérotation automatique des repères, bibliothèque de tâches, modèles de style,
  historique des projets (IndexedDB), raccourcis clavier, export JPG/PNG et ZIP. 100 % local.
