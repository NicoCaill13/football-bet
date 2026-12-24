# Étape 3 (issue #13) : rapport final UCL

Date : 2026-12-24. Branche : `feature/pre-match-engine-stage-3`. Audit préalable : `docs/reports/stage-3-coverage.md` (situation avant import).

## 1. Synthèse

- **UCL : partielle, sous `SKIP`.** Les 647 matchs de 2023 à 2026 sont en base. Seuls les matchs entre deux clubs du Big Five peuvent être prédits.
- **Test 2025-2026, lu une seule fois : PASS.** Sur 78 matchs Big Five, Log-Loss moyen de 0,7485 contre 0,7938 pour les fréquences passées, soit −0,0453 (erreur type 0,0145).
- **Aucune comparaison au marché, ni EV, ni CLV** : aucune source de cotes UCL n'est autorisée. Battre des fréquences passées ne dit rien d'une rentabilité.
- **UEL et UECL : bloquées par le plan** football-data.org. Aucun match, aucune prédiction.
- **Actualités : lot 4a livré, en observation locale.** Dépôts manuels et extraction par règles, sans LLM ni RSS. Aucun effet sur les prédictions (`observationOnly: true`, `weight: 0`).
- **Repos, congestion et effet du score de l'aller** : reportés.
- **L'Étape 3 n'est donc pas complète au sens de l'issue #13** (voir § 10).

## 2. État du code

| Lot | Commit | Contenu |
|---|---|---|
| 1a | `d9302ab` | Formats UCL par saison, disponibilité reconstruite, score de l'aller |
| 1b | `bf58d71` | `PPL` et `DED` en contexte uniquement, garde anti-pronostic |
| 2 | `3e189e2` | Modèle UCL, évaluation chronologique, réglages figés |
| Ouverture | `054a420` | Publication UCL entre clubs du Big Five |
| 4a | `3facfbb` | Archive locale d'actualités, en observation seule |

Aucune dépendance ajoutée pendant l'étape. Une seule migration, celle du lot 4a (`20261224180000_news_observation`), appliquée à la base `engine` le 24 décembre 2026, après sauvegarde ; les lignes existantes sont identiques avant et après.

## 3. Couverture

« Big Five » : deux clubs du Big Five. « Contexte » : au moins un club `PPL` ou `DED`, l'autre étant couvert. « Hors couverture » : au moins un club sans championnat accessible.

### 3.1. Par saison et par phase

| Saison | Phase | Matchs | Joués | Big Five | Contexte | Hors couverture |
|---|---|---|---|---|---|---|
| 2023-2024 | GROUP_STAGE | 96 | 96 | 32 | 22 | 42 |
| 2023-2024 | LAST_16 | 16 | 16 | 10 | 4 | 2 |
| 2023-2024 | QUARTER_FINALS | 8 | 8 | 8 | 0 | 0 |
| 2023-2024 | SEMI_FINALS | 4 | 4 | 4 | 0 | 0 |
| 2023-2024 | FINAL | 1 | 1 | 1 | 0 | 0 |
| **2023-2024** | **Total** | **125** | **125** | **55** | **26** | **44** |
| 2024-2025 | LEAGUE_STAGE | 144 | 144 | 51 | 23 | 70 |
| 2024-2025 | PLAYOFFS | 16 | 16 | 4 | 8 | 4 |
| 2024-2025 | LAST_16 | 16 | 16 | 8 | 6 | 2 |
| 2024-2025 | QUARTER_FINALS | 8 | 8 | 8 | 0 | 0 |
| 2024-2025 | SEMI_FINALS | 4 | 4 | 4 | 0 | 0 |
| 2024-2025 | FINAL | 1 | 1 | 1 | 0 | 0 |
| **2024-2025** | **Total** | **189** | **189** | **76** | **37** | **76** |
| 2025-2026 | LEAGUE_STAGE | 144 | 144 | 51 | 23 | 70 |
| 2025-2026 | PLAYOFFS | 16 | 16 | 4 | 2 | 10 |
| 2025-2026 | LAST_16 | 16 | 16 | 12 | 0 | 4 |
| 2025-2026 | QUARTER_FINALS | 8 | 8 | 6 | 2 | 0 |
| 2025-2026 | SEMI_FINALS | 4 | 4 | 4 | 0 | 0 |
| 2025-2026 | FINAL | 1 | 1 | 1 | 0 | 0 |
| **2025-2026** | **Total** | **189** | **189** | **78** | **27** | **84** |
| **2026-2027** | **LEAGUE_STAGE** | **144** | **108** | **48** | **20** | **76** |

Les trois finales jouées sont déclarées sur terrain neutre par configuration, faute de stade fournisseur.

### 3.2. Clubs et identités

| Saison | Clubs | Big Five | `PPL` / `DED` | Sans championnat couvert |
|---|---|---|---|---|
| 2023-2024 | 32 | 19 | 5 | 8 |
| 2024-2025 | 36 | 22 | 4 | 10 |
| 2025-2026 | 36 | 22 | 4 | 10 |
| 2026-2027 | 36 | 21 | 4 | 11 |

- 71 clubs distincts sur quatre saisons. La file d'identité est vide.
- 75 décisions validées par le propriétaire du projet : Girona rattaché à l'équipe existante, 32 clubs UCL et 42 clubs `PPL`/`DED` créés. Aucun rapprochement automatique.
- Résoudre une identité ne rend pas un club prédictible.

**25 clubs sans championnat couvert** (nombre de matchs UCL) : Club Brugge (30), Galatasaray (26), Shakhtar (22), Bodø/Glimt (20), Celtic (16), København (16), Slavia Praha (16), Slovan Bratislava (16), Crvena Zvezda (14), Salzburg (14), Young Boys (14), Olympiakos (10), Qarabağ (10), AEK (8), Dinamo Zagreb (8), Fenerbahçe (8), Kairat (8), LASK (8), Paphos (8), Sabah (8), Sparta Praha (8), Sturm Graz (8), Union Saint-Gilloise (8), Viking (8), Antwerp (6).

### 3.3. Score à 90 minutes et disponibilité

| Saison | `ESTIMATED` | `OBSERVED` | Non joués |
|---|---|---|---|
| 2023-2024 | 122 | 3 | 0 |
| 2024-2025 | 186 | 3 | 0 |
| 2025-2026 | 186 | 3 | 0 |
| 2026-2027 | 0 | 108 | 36 |

- À l'import, les 611 scores UCL et les 2 121 scores `PPL`/`DED` en base étaient identiques aux scores à 90 minutes du fournisseur.
- Les 9 matchs avec prolongation ou tirs au but sont notés sur `regularTime`, jamais sur `fullTime`. Dans le rejeu historique, ils n'alimentent aucune estimation.
- `ESTIMATED` vaut coup d'envoi + 150 min. Aucun résultat 2026-2027 n'est estimé.
- Contexte : 1 224 matchs `PPL` et 1 224 matchs `DED`, saisons 2023-2024 à 2026-2027.

## 4. `SKIP` et motifs

| Motif | Portée constatée |
|---|---|
| `LEAGUE_NOT_COVERED` : club sans championnat couvert | 280 matchs : 44, 76, 84, 76 selon la saison |
| `CONTEXT_LEAGUE_NOT_OPEN` : club `PPL` ou `DED` | Production seulement : 4 des 36 matchs restants de 2026-2027 |
| `NEFF_BELOW_MIN` : `N_eff` < 8 | 9 matchs de contexte en 2023-2024 ; aucun match Big Five |
| `LEAGUE_GRAPH_DISCONNECTED`, `LEAGUE_LINKS_BELOW_MIN` : moins de 5 confrontations passées | Aucun match en 2024-2025 ni 2025-2026 |
| `NATIONAL_FIT_FAILED`, `CONTINENTAL_FIT_FAILED` | Aucun match en 2024-2025 ni 2025-2026 |
| `LOCKED` : à partir de `lockAt` | Vérifié par tests avant, à et après |
| `UEL`, `UECL` | Bloquées par le plan, refusées avant toute lecture |

Un match en `SKIP` ne reçoit jamais de force par défaut.

## 5. Modèle

Pour chaque match, à T = coup d'envoi − 10 min :

```
ln λ_dom = μ + γ·(0 si terrain neutre, sinon 1) + att_dom + def_ext + (S_dom − S_ext)/2
ln λ_ext = μ + att_ext + def_dom − (S_dom − S_ext)/2
```

- **Forces nationales** : Poisson de l'Étape 2 (demi-vie 365 jours, ν = 0,01), recentré sur les clubs de la division à la date du match. Un résultat UCL ne modifie jamais la force d'un club.
- **Couche UCL** : μ, γ et le niveau `S` de chaque championnat (somme nulle, pénalité κ) sont réestimés à chaque T sur les seuls résultats admissibles. μ et γ ne sont pas pénalisés.
- **Score de l'aller** : calculable du point de vue des équipes du retour, sans effet sur les buts prédits.
- xG : aucune source autorisée, `w = 0`.

## 6. Protocole d'évaluation

- 2023-2024 : amorçage. 2024-2025 : choix des réglages. 2025-2026 : test.
- Périmètre `ESTIMATED_SIMULATION` : disponibilités reconstruites. **Aucun résultat de ce rapport n'est prospectif.**
- Erreurs types calculées par semaine UTC. Métrique principale : Log-Loss moyen des trois marchés.
- Règle inscrite dans le commit `3e189e2` avant la lecture de 2025-2026 : si le modèle bat les fréquences passées sur les matchs Big Five à H-10, seuls ces matchs peuvent ouvrir. `PPL` et `DED` restent en `SKIP` quel que soit leur score.

| | Moteur | Données | Configuration |
|---|---|---|---|
| Sélection 2024-2025 | `3e189e2` | `207cf0ac…cccd` | `46b0be4b…9f85` |
| Test 2025-2026 | `3e189e2` | `38caa1d6…8d1a` | `46b0be4b…9f85` |

La sélection avait d'abord été calculée sur une copie de travail non committée. Rejouée depuis un clone propre de `3e189e2`, elle donne un rapport identique, version du moteur mise à part. Un recalcul séparé, sans code du moteur, redonne les mêmes Log-Loss moyens à six décimales sur 2024-2025. Il n'a pas été fait sur 2025-2026.

## 7. Qualité des prédictions à 90 minutes

### 7.1. Choix des réglages (2024-2025, 113 matchs)

| Demi-vie | κ = 0,01 | κ = 0,03 | κ = 0,1 | κ = 0,3 | Sans écart entre championnats |
|---|---|---|---|---|---|
| 365 jours | 0,79922 | 0,79589 | 0,79382 | 0,79470 | 0,79721 |
| 730 jours | 0,79840 | 0,79532 | **0,79358** | 0,79463 | 0,79717 |

Retenu : κ = 0,1, demi-vie 730 jours. Les écarts offensifs et défensifs séparés sont rejetés : gain de 0,0041, inférieur à une erreur type (0,0045).

### 7.2. Log-Loss à H-10

| Saison | Périmètre | Matchs | Modèle | Fréquences | Écart (erreur type) |
|---|---|---|---|---|---|
| 2024-2025 | Tous | 113 | 0,7936 | 0,7957 | −0,0021 (0,0111) |
| 2024-2025 | Big Five | 76 | 0,7714 | 0,7864 | −0,0150 (0,0136) |
| 2024-2025 | Contexte | 37 | 0,8392 | 0,8147 | +0,0245 (0,0217) |
| 2025-2026 | Tous | 105 | 0,7485 | 0,7901 | −0,0417 (0,0124) |
| **2025-2026** | **Big Five (décide)** | **78** | **0,7485** | **0,7938** | **−0,0453 (0,0145)** |
| 2025-2026 | Contexte | 27 | 0,7484 | 0,7794 | −0,0310 (0,0155) |

### 7.3. Détail par marché, test Big Five (78 matchs)

| Marché | Log-Loss modèle | Log-Loss fréquences | Écart (erreur type) | Brier modèle | Brier fréquences |
|---|---|---|---|---|---|
| 1N2 | 0,9351 | 1,0411 | −0,1060 (0,0295) | 0,5504 | 0,6292 |
| Over/Under 2,5 | 0,6394 | 0,6616 | −0,0222 (0,0143) | 0,2240 | 0,2343 |
| BTTS | 0,6709 | 0,6787 | −0,0078 (0,0154) | 0,2391 | 0,2428 |

- **Horizons** : Log-Loss moyen de 0,7485 à H-1h et 0,7483 à H-24h. Les écarts entre horizons sont négligeables.
- **Elo européen, 1N2** : 0,9686 sur les mêmes 78 matchs ; le modèle fait mieux de 0,0335 (0,0286), écart non concluant. En 2024-2025, l'Elo était devant (0,9557 contre 0,9691 sur 76 matchs), sans conclusion non plus. Cet Elo ne traite pas les finales comme neutres.
- **Écarts entre championnats, Big Five** : gain de 0,0112 (0,0079) sur le test, 0,0004 (0,0046) en 2024-2025. Utilité non démontrée.
- **Dixon-Coles** : simple mesure, 0,7482 contre 0,7485. Non activé.

## 8. Limites

- **Référence facile à battre.** Le test est un garde-fou, pas une preuve de qualité face au marché.
- **Seul le 1N2 est concluant.** Over/Under et BTTS restent dans l'incertitude.
- **Buts sous-estimés sur le test** : 3,16 prédits par match contre 3,50 observés (Big Five). En 2024-2025 : 2,86 contre 2,88. Aucun réglage n'a été modifié après la lecture.
- **Gain instable** : −0,0150 en 2024-2025, −0,0453 en 2025-2026.
- **2025-2026 n'est plus un test neuf.** Toute évolution devra être confirmée sur des matchs à venir.
- **Trois scores de 2025-2026 étaient connus avant le test** : ceux des prolongations, affichés pendant l'audit. Un seul est dans le périmètre décisif, la finale.
- **Reports passés indétectables** : le fournisseur ne donne que l'horaire final.

## 9. Ouverture en production

- `engine:predict-upcoming` traite les cinq championnats, puis l'UCL sous un manifeste séparé, avec les réglages du § 7.1.
- `lockAt` = coup d'envoi − 5 min, vérifié avant le calcul puis à la publication sur l'horloge de la base.
- **Écart assumé** : l'historique a été collecté en décembre 2026. Les forces des anciens matchs sont donc reconstituées à leur date avec des disponibilités estimées, à partir des seules données collectées avant T. Sans cela, aucun match passé ne serait utilisable. Un test vérifie, sur données synthétiques, que la production donne les probabilités du modèle évalué.
- En production, les scores à 90 minutes des matchs prolongés servent aussi à l'estimation, puisqu'ils ont été réellement collectés. Le rejeu historique ne le reproduit pas. L'apprentissage compte 327 matchs au 24 décembre 2026.
- **Aucune prédiction UCL n'est publiée à ce jour.** Une répétition à blanc prévoit 11 matchs sur les 36 restants : 6 les 19 et 20 janvier 2027, 5 le 27 janvier.
- La fenêtre est de 8 jours : premières publications possibles à partir du 11 janvier 2027 au soir, après `engine:sync-fixtures`. Rien n'est automatisé.

## 10. Acceptation de l'issue #13

| Critère | État |
|---|---|
| Divisions successives | Testé |
| Graphe déconnecté | Testé |
| Terrain neutre | Testé |
| Inversion domicile/extérieur au retour | Testé |
| Formats historiques | Testé |
| Prolongation et tirs au but notés sur `regularTime` | Testé |
| Aucun appel `EL` ni code fournisseur `UCL` | Testé : refusés avant l'appel réseau |
| Club non résolu ou hors couverture en `SKIP` | Testé |
| Avant, à et après `lockAt` | Testé |
| Sorties LLM sans effet sur les prédictions | **Non applicable tel quel** : aucune sortie LLM. Isolation du lot 4a testée, voir ci-dessous |

Contrôles sur le code de l'ouverture : 488 tests unitaires et 58 tests d'intégration passent, typecheck sans erreur, lint à 0 erreur et 95 avertissements.

Ajout après la rédaction initiale : `test/integration/predict-continental.int-spec.ts` exerce le run UCL de bout en bout sur une base de test, avec la configuration livrée et des données synthétiques (publication, second passage sans doublon, `SKIP` d'un match de contexte et d'un club non couvert, refus à `lockAt` et pendant le run). La suite d'intégration passe à 60 tests. Auparavant, ce chemin n'était couvert qu'en unitaire.

**Lot 4a, actualités en observation.** Deux tests portent l'isolation :

- `test/architecture/news-isolation.spec.ts` échoue si un fichier hors du module d'actualités l'importe, même indirectement.
- `test/integration/predict-continental.int-spec.ts` compare, sur données synthétiques, les sorties Big Five et UCL sans actualités, avec, puis avec des actualités contradictoires : elles sont identiques.

Avec ce lot, 572 tests unitaires et 74 tests d'intégration passent. Les commandes `engine:news-*` sont manuelles, jamais en CRON. Aucune actualité n'est déposée à ce jour. Mode d'emploi : `docs/news-observation.md`.

Limites du lot 4a :

- Le rappel et la précision des règles ne sont pas mesurés sur de vrais communiqués. La relecture de chaque aperçu est obligatoire.
- Un gentilé en minuscules (« le défenseur lensois X est suspendu ») attribue à tort le joueur au club émetteur.
- « PSG » et « Paris Saint-Germain » ne sont pas reconnus comme adversaire.
- `OWN_NOTE` est une déclaration : un article recopié dans une note n'est pas détecté.
- Une lecture SQL des actualités sans effet sur les sorties passerait inaperçue.

**Non livré :**

- **Actualités, collecte RSS et extraction LLM** : hors du lot 4a, non démarrées. Aucun flux n'a de droits confirmés ; le fournisseur LLM et son coût restent à choisir.
- **Repos, congestion, effet du score de l'aller** : reportés, faute de saison de test neuve. Sans coupes nationales ni qualifications, la congestion serait sous-estimée.

## 11. État de la V1.0

| Compétition | État |
|---|---|
| L1, LL, PL, SA, BUN | Livrées (Étapes 1 et 2) |
| UCL | Partielle : matchs entre clubs du Big Five, le reste en `SKIP` |
| UEL, UECL | Bloquées par le plan |
| `PPL`, `DED` | Contexte uniquement, jamais prédites |

L'issue #13 est fermée depuis le 24 décembre 2026, 15 h 08 UTC, juste après la fusion de la PR #24. Cette fermeture ne signifie pas que tout est livré. Restent hors livraison :

- UEL et UECL, bloquées par le plan du fournisseur ;
- actualités : collecte RSS et extraction par LLM ;
- repos et congestion.

La V1.0 à huit compétitions n'est donc pas complète. `docs/spec-v1.md` décrit toujours la cible initiale, avec une note de périmètre en tête.

## 12. Archives et reproduction

Dans `~/Lab/Own/football-bet-artifacts/`, hors Git :

| Fichier | SHA-256 |
|---|---|
| `stage-3-ucl/ucl-selection-2024-3e189e2.json` | `28998556…6eb4` |
| `stage-3-ucl/ucl-test-2025.json` | `cc46e8aa…ec03` |
| `engine-before-lot1a-20261224T121359.dump` | `9cb264c0…6dd` |
| `engine-before-lot1b-20261224T122326.dump` | `a3fa920b…aac0` |

Les deux sauvegardes se lisent en entier ; leur restauration n'a pas été testée.

```bash
npm run engine:evaluate-ucl -- --report selection-2024.json
```

Cette commande est en lecture seule et ne charge pas 2025-2026. L'option `--unlock-test` relit la saison de test : elle ne doit plus servir à choisir un réglage.
