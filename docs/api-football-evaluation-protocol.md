# Protocole des études API-Football (issue #86)

Écrit le 28 décembre 2026, **avant tout import** et avant toute lecture des nouvelles données. Trois études : UCL élargie, xG par équipe, fatigue.

## Règles communes

| Règle                        | Choix                                                                                                |
| ---------------------------- | ---------------------------------------------------------------------------------------------------- |
| Instant de décision          | H-10 min, périmètre `ESTIMATED_SIMULATION` : aucun de ces résultats n'est prospectif                 |
| Mesure de décision           | Log-Loss moyen des trois marchés, 1N2, O/U 2,5 et BTTS, sur 90 minutes                               |
| Comparaison                  | Appariée, mêmes matchs pour les deux modèles, erreur type par semaine UTC                            |
| Seuil                        | Gain avec **z ≤ −2,4**, soit 5 % au total pour trois études                                          |
| Mesures secondaires          | Log-Loss par marché, par championnat et par saison, Brier, calibration. **Elles ne décident jamais** |
| Réglages                     | Grilles ci-dessous, fermées. Aucun ajout après lecture du test                                       |
| Lecture du test              | **Une seule fois**, après un commit qui fixe le code et les réglages retenus                         |
| Entre deux variantes proches | La plus simple gagne si le gain en réglage est inférieur à une erreur type                           |

- Un seuil manqué donne **« non démontré »**, jamais « presque réussi ». Le résultat est publié dans tous les cas.
- Un seuil atteint n'active rien : il permet de **proposer** une publication en observation, sous une version de configuration dédiée et avec une nouvelle autorisation.
- Toute modification de ce protocole se fait par une PR datée, avant la lecture concernée.

## Ce qui a déjà été vu

- Saisons 2022-2027 des cinq championnats : déjà consultées pour les buts, le consensus et l'écart au marché. Les études xG et fatigue y sont donc **exploratoires**.
- UCL 2024-2025 et 2025-2026 : déjà lues pour les matchs entre clubs des cinq championnats, du Portugal et des Pays-Bas. Les matchs avec un club d'un autre championnat n'ont **jamais été évalués**.
- xG d'API-Football : vus sur quelques matchs isolés pendant l'essai du 27 décembre. Présents en janvier 2025, absents en janvier 2023. Le 28 décembre, un sondage a cherché leur **présence** sur quelques matchs, sans afficher de valeur.

## Étude 1 : UCL élargie

**Question :** le modèle UCL bat-il les fréquences passées sur les matchs avec un club des nouveaux championnats de contexte ?

| Point                | Choix                                                                                                                   |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Référence            | Fréquences des résultats UCL passés, comme à l'étape 3                                                                  |
| Réglages             | Ceux de l'étape 3, inchangés : demi-vie 730 jours, κ = 0,1. **Aucun réglage dans cette étude**                          |
| Amorçage             | 2023-2024                                                                                                               |
| Test                 | 2024-2025 et 2025-2026 ensemble : 160 matchs au plus, avant exclusions                                                  |
| Conditions par match | `N_eff ≥ 8` pour les deux clubs, championnats reliés, au moins 5 confrontations passées. Sinon `SKIP`, compté par motif |

Pour proposer l'ouverture, les **trois** conditions sont exigées :

1. gain sur les fréquences avec z ≤ −2,4 ;
2. gain moyen dans chacune des deux saisons ;
3. pas de dégradation des matchs entre clubs des cinq championnats : l'écart avec le modèle actuel reste sous z = +2.

**Puissance :** l'erreur type était de 0,0145 sur 78 matchs. Sur 160, il faudrait un gain d'environ 0,025 pour conclure. Un gain plus faible peut exister sans être démontré.

Les matchs `PPL` et `DED` sont rapportés à part. Leur première lecture était contradictoire : +0,0245 puis −0,0310.

## Étude 2 : xG par équipe

**Question :** remplacer une partie des buts par des xG améliore-t-il l'estimation des forces ?

| Point                 | Choix                                                                                                                |
| --------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Référence             | Poisson publié : buts seuls, `w = 0`, demi-vie 365 jours, ν = 0,01                                                   |
| Variante              | Cible `w · xG_adj + (1 − w) · buts`, spec § 5                                                                        |
| Grille                | `w` ∈ {0 ; 0,25 ; 0,5 ; 0,75 ; 1} × recalibrage {κ = 1 ; κ par championnat, appris sur l'entraînement}. Rien d'autre |
| Championnats          | Les cinq ensemble, un seul `w` pour tous                                                                             |
| xG absents d'un match | Ce match compte avec ses buts seuls, dans l'entraînement. Il est compté dans le rapport. Aucun autre fournisseur     |

**Disponibilité des xG.** L'heure réelle de publication des anciens xG est inconnue, et la spec (§ 3) interdit de leur appliquer l'estimation des résultats, « coup d'envoi + 150 min ». Règle de cette étude, ajoutée le 28 décembre 2026 avant tout import :

- les xG d'un match sont supposés disponibles **48 heures après son coup d'envoi**. Avant ce délai, le match compte avec ses buts seuls, comme un match sans xG ;
- la règle vaut pour l'estimation des forces et pour celle de κ ;
- c'est une **hypothèse, pas une observation**. Elle sert à cette étude seulement. La base garde la date de collecte, `OBSERVED` ;
- 48 heures est fixé d'avance et ne fait pas partie de la grille. Aucun autre délai ne sera essayé après lecture du test ;
- une correction tardive des xG par le fournisseur reste invisible : limite à écrire dans le rapport.

Effet attendu faible : de 2023-2024 à 2025-2026, aucune équipe n'a rejoué en championnat dans les 48 heures (10 512 matchs d'équipe). Le délai retire en moyenne les xG des 3 derniers matchs du même championnat.

Pour une publication en observation, seule la date de collecte réelle comptera.

**Saisons.** Une saison est couverte si au moins 95 % de ses matchs ont des xG **dans chacun** des cinq championnats. Ce contrôle porte sur la présence des valeurs, pas sur la qualité des prédictions. Les saisons couvertes sont prises dans l'ordre :

| Saisons couvertes terminées | Amorçage                                            | Réglage          | Test                                         |
| --------------------------- | --------------------------------------------------- | ---------------- | -------------------------------------------- |
| 3 ou plus                   | La première, et les plus anciennes au-delà de trois | L'avant-dernière | La dernière                                  |
| 2                           | La première                                         | La seconde       | Matchs 2026-2027 joués à la date de l'import |
| 1 ou 0                      | Étude reportée                                      |                  |                                              |

Limites à écrire dans le rapport : npxG et xG par tir absents, donc penaltys inclus et aucun ajustement selon le score. Version de la méthode xG inconnue : une rupture entre deux saisons peut passer inaperçue. κ par saison est affiché pour la repérer.

Le poids réduit des matchs avec carton rouge avant la 60e (spec § 5) n'est **pas** testé ici : il changerait aussi la référence.

## Étude 3 : fatigue

**Question :** le repos et la densité des matchs apportent-ils une information que les forces n'ont pas ?

| Point       | Choix                                                                                                                     |
| ----------- | ------------------------------------------------------------------------------------------------------------------------- |
| Référence   | Poisson publié, sans variable de calendrier                                                                               |
| Variables   | Écart entre les deux équipes de : jours de repos, plafonnés à 7 ; matchs joués sur 14 jours. **Deux variables, pas plus** |
| Effet       | Ajouté à `ln λ` d'une équipe, retiré à l'autre. Coefficients communs aux cinq championnats                                |
| Grille      | {repos seul ; densité seule ; les deux}                                                                                   |
| Calendriers | Championnat, coupes nationales, UCL, UEL et UECL. Les résultats de coupe ne servent jamais                                |
| Saisons     | 2022-2023 et 2023-2024 pour estimer, 2024-2025 pour choisir, 2025-2026 pour tester                                        |

- Seuls les matchs **joués avant T** comptent. Le prochain match à venir n'est pas utilisé : sa date connue à l'époque ne peut pas être reconstituée.
- Une équipe dont le calendrier de coupes manque rend le match inéligible, dans les deux modèles. Une absence de donnée n'est pas « aucun match de coupe ».
- Matchs sur 7 jours, déplacements et prolongations (spec § 4.4) : non testés, pour ne pas multiplier les essais.

## Confirmation prospective

Un modèle exploratoire accepté serait publié en observation à côté de Poisson, puis comparé match par match sur des matchs futurs, comme prévu pour le consensus (#70). Il ne remplacerait Poisson qu'après cette confirmation.

## Avant la bascule

- [x] Sonder le début réel des xG avec le plan Free : courant janvier 2023 pour la Premier League, la Ligue 1 et la Liga, présents fin mai et début juin 2023 en Serie A et en Bundesliga (détail dans #86). Le champ `coverage.predictions` ne le prouve pas
- [x] Vérifier que les saisons 2022-2023 à 2025-2026 des coupes nationales existent chez le fournisseur : déclarées, contenu non lu

Ces deux contrôles lisent la **présence** des données. Ils ne changent pas les règles ci-dessus.
