# Stockage des xG, cartons et calendriers de coupes (issue #85)

**Proposition, rien n'est appliqué.** Le SQL est dans [`proposals/`](proposals/) : aucune commande de migration ne le lit. Il devient une migration après une autorisation explicite.

## Décisions proposées

| Donnée                   | Choix                                                                           |
| ------------------------ | ------------------------------------------------------------------------------- |
| xG par équipe            | **Stocker** : `MatchExpectedGoals`                                              |
| Cartons rouges           | **Stocker** la minute du premier rouge de chaque équipe : `MatchDismissals`     |
| Coupes et qualifications | **Stocker** le calendrier seul : `TeamCalendarEntry` et `CalendarCoverage`      |
| Penaltys                 | **Ne pas stocker** : sans npxG ni xG par tir, aucun calcul prévu ne les utilise |
| Minutes par joueur       | **Ne pas stocker** : utiles seulement à l'effet des actualités, non autorisé    |

Les réponses brutes du fournisseur sont à conserver comme fichiers pendant l'import (#83). Penaltys et minutes pourront ainsi être extraits plus tard, sans nouvel abonnement.

## Règles

- **Fournisseur et date de collecte** : portés par `SourceArtifact`, comme pour les autres archives.
- **Version de méthode xG** : `UNKNOWN` chez API-Football, qui n'en déclare pas.
- **Valeur absente** : aucune ligne. Jamais zéro, jamais une seule équipe, jamais un autre fournisseur.
- **Aucun rouge ou information inconnue** : une ligne avec des minutes vides signifie « aucun rouge » ; pas de ligne signifie « inconnu ».
- **Minute d'un rouge** : temps réglementaire, de 0 à 90. Un rouge à 90+3 est noté 90, un rouge en prolongation est ignoré.
- **Aucun match de coupe ou information inconnue** : seule une ligne `CalendarCoverage` prouve que le calendrier d'une compétition a été lu en entier, jusqu'à une date.
- **Aucun score de coupe n'est stocké** : il ne peut donc alimenter ni Elo ni les forces de buts (spec § 4.4).
- **Tables immuables** : une correction du fournisseur ajoute une ligne, liée à un nouvel artefact.

## `eligibleForXgModel`

Le drapeau existe déjà et reste une décision d'éligibilité du match, pas une preuve de présence des xG. Un modèle xG devra exiger **les deux** : drapeau vrai et ligne `MatchExpectedGoals`.

## Vérifications sur base jetable

- S'applique après toutes les migrations, sans modifier un seul objet existant
- Retour arrière : schéma identique à l'état initial
- Lignes valides acceptées
- Refusés : doublon, xG d'une seule équipe, xG négatif, minute hors limites, modification et suppression

## Pour appliquer, après autorisation

1. Déplacer le SQL dans `prisma/engine/migrations/<date>_api_football_storage/`, et le retour arrière dans `prisma/engine/rollback/`.
2. Ajouter les quatre modèles à `schema.prisma` et des tests d'intégration.
3. Sauvegarder la base, puis lancer `npm run engine:migrate:deploy` avec le rôle `engine`.
