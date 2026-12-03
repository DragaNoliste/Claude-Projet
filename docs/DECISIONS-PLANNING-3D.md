# Décisions prises pendant la mission Planning + Vue 3D

Vous dormiez : aucune question n'a été posée. Voici chaque choix, avec la raison.

## Planning (phase A)
- **Stockage** : un seul document par projet dans la table existante `kv` (clé `schedule:<projet>`). Aucune nouvelle table, donc aucune migration de la base.
- **Accès** : la route générique `/api/kv` refuse d'écrire les clés `schedule:` (403). Tout passe par `/api/schedule/*`, qui contrôle les droits et écrit le journal d'audit.
- **Droits** : le plan se modifie par chef (manager) ou administrateur. Une déclaration d'avancement demande le droit de modification. Confirmer ou rejeter : chef ou administrateur. Le rôle « chantier » n'a pas accès au planning.
- **Déclaration d'un chef ou d'un admin** : confirmée tout de suite (ils sont ceux qui confirment, inutile de se confirmer soi-même). Celle d'un opérateur passe « À confirmer ».
- **Plan par défaut** : un réservoir = 8 activités (Débitage → Livraison). Les réservoirs démarrent par vagues de 8, tous les 8 jours ouvrés, sinon 57 réservoirs en parallèle donnent un plan irréaliste. Codes courts `T01-DEB`.
- **Calendrier** : lundi–samedi par défaut, jours fériés configurables.
- **Version cloud** : l'écran Planning affiche « Disponible en mode local ».
- **Avancement automatique** : pour les activités liées à une étape, calculé avec `partprogress.ts` (pondéré par le poids).
- **Import MS Project XML / Primavera XER** : NON fait (optionnel dans la demande). À faire.

## Suivi projet (phase B)
- Aucune notion d'argent. La prévision `planning.ts` est réutilisée sans être modifiée.

## Vue 3D (phase C)
- **Où** : bouton « Vue 3D » dans la fiche réservoir (au-dessus du schéma 2D, qui reste). Chargement à la demande (la bibliothèque `three` n'est pas dans le chargement initial).
- **Fiche géométrie** : stockée sous la clé `tankgeo:<projet>:<code>`. Écriture réservée à l'administrateur (garde ajoutée dans `server/api.mjs`, avec test), lecture pour tous.
- **Valeurs manquantes** : déduites des repères (poids, nombre de tôles) et marquées « estimé » sous la vue.
- **Date de livraison d'un repère** : le tampon (date de dernière modification du repère), sinon les clôtures hebdomadaires, sinon la dernière date connue.
- **Pourcentage livré** : pondéré par le poids, identique à la page Avancement (test à l'identique). Un repère livré à moitié compte comme sur Avancement ; un repère prévu en mode Prévision compte entier.
- **Liaison réservoir ↔ repères** : repère client, puis nom, puis numéro, puis (dernier recours) fin du numéro (« TC01 ») + début du nom, seulement si un seul candidat.
- **Comptes de test** : créés uniquement dans la base de développement `data/annotator-dev.db`, jamais dans la vraie base.

## Limite connue
- Un plan créé « à partir d'aujourd'hui » ne colle pas à un projet déjà avancé à 75 %. Il faut régler la date de début du projet. C'est visible dans la capture Suivi projet (« +75,5 pts »).
- Dans la base de développement, beaucoup de repères ont la même date (une seule semaine) : la lecture 3D est alors courte. Avec des tampons réels, la frise est plus longue.
