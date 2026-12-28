# Stockage des xG, cartons et calendriers de coupes (issue #85)

Migration `20261228100000_api_football_storage`, autorisée le 28 décembre 2026. `engine:store-match-details` remplit les xG et les cartons, `engine:import-cup-calendars` les calendriers. **Aucun modèle ne lit ces tables.**

## Décisions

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

- **Date de disponibilité** : celle de la collecte, `OBSERVED`. L'estimation « coup d'envoi + 150 min » vaut pour les résultats, **jamais pour les xG** (spec § 3). Une étude sur d'anciens matchs devra donc écrire sa propre hypothèse.
- **Match terminé après prolongation** : ni xG ni cartons, car les valeurs dépassent 90 minutes.
- **Cartons rouges** : enregistrés seulement si les événements et les statistiques donnent le même nombre. Sinon, inconnus et signalés (`RED_CARDS_DISAGREE`).

## Remplir les xG et les cartons

```bash
npm run engine:store-match-details -- --details-dir /chemin/hors/depot
```

La commande lit les détails archivés par `engine:import-api-football`, sans aucun appel réseau. Elle affiche par saison ce qui est enregistré et ce qui manque. Une relance n'ajoute rien ; un nouveau téléchargement ajoute une ligne seulement si une valeur a changé.

## Remplir les calendriers

```bash
npm run engine:import-cup-calendars -- --seasons 2023,2024
```

Sur demande seulement, un appel par compétition et par saison. La commande lit les coupes et supercoupes nationales des cinq pays, l'UCL, l'UEL et l'UECL. Elle enregistre **les dates des matchs joués, jamais un score**, et ne crée ni match ni club.

- **Importer d'abord le championnat** de la même saison. Si un de ses clubs n'est pas relié à API-Football, le calendrier est refusé en entier, avec le nom du club : ses matchs de coupe manqueraient sans que personne ne le voie.
- Les autres clubs non reliés, par exemple d'une division inférieure, sont ignorés.
- Match arrêté : compté, car il a été joué au moins en partie. Match gagné sur tapis vert : ignoré.
- `completeBefore` est fixé 24 heures avant la collecte, car un match du dernier jour peut manquer.

**Pour lire un calendrier**, partir de la dernière ligne `CalendarCoverage` de la compétition et de la saison, puis prendre les dates du même artefact. L'UCL figure aussi parmi les matchs du moteur : compter **au plus un match par équipe et par jour** en réunissant les deux sources.

## `eligibleForXgModel`

Le drapeau existe déjà et reste une décision d'éligibilité du match, pas une preuve de présence des xG. Un modèle xG devra exiger **les deux** : drapeau vrai et ligne `MatchExpectedGoals`.

## Vérifications sur base jetable

- S'applique après toutes les migrations, sans modifier un seul objet existant
- Retour arrière : schéma identique à l'état initial
- Lignes valides acceptées
- Refusés : doublon, xG d'une seule équipe, xG négatif, minute hors limites, modification et suppression

## Retour arrière

`prisma/engine/rollback/20261228100000_api_football_storage.sql` supprime ces quatre tables et leur contenu. Sauvegarder la base avant.
