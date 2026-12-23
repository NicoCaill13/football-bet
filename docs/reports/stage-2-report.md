# Étape 2 (issue #12) : rapport d'ablation et de calibration, décision d'activation

Date : 2026-12-23. Branche : `feature/pre-match-engine-stage-2`. Base : `engine` (22 333 matchs, Big Five).

## Protocole commun

- Validation : saisons 2019-2020 à 2021-2022 (sélection des grilles, poids du consensus, calibration de sortie).
- Test : saisons suivantes, **périmètre constant de 7 594 matchs** à l'horizon principal H-10 min (L1 1 379, LL 1 649, PL 1 631, SA 1 641, BUN 1 294), N_eff ≥ 8.
- Périmètre `ESTIMATED_SIMULATION` : disponibilités reconstruites, cotes CSV non horodatées. Le périmètre `STRICT` reste vide (aucune cote horodatée à T) : **aucun résultat de ce rapport n'est un résultat prospectif**.
- Comparaisons appariées par semaine UTC (z), Log-Loss en métrique principale.
- Reproduction (lecture seule) :
  ```bash
  npm run engine:compare-models -- --no-persist --report compare.json
  npm run engine:bootstrap -- --comparison compare.json --report bootstrap.json
  npm run engine:simulate -- --bootstrap bootstrap.json --report simulate.json
  ```

## 1. Sources xG (bloqué)

| Source | Résultat |
|---|---|
| football-data.org (gratuit) | aucune statistique ni xG dans les matchs |
| API-Football (gratuit) | `expected_goals` disponible, mais saisons 2022 à 2024 seulement, 100 requêtes/jour, un appel par match |
| Understat, FBref | conditions d'accès non vérifiables (site en maintenance, 403) |

Aucun xG de la saison courante ni donnée tir par tir n'est accessible gratuitement : intégration xG, recalibrage d'échelle, méthode hybride (`w` calibré) et ajustement par scénario **non réalisés**. `w = 0` reste le seul modèle de buts.

## 2. Ablation des modèles, Log-Loss test (1N2 / O-U 2,5 / BTTS)

| Championnat | Champion Poisson | Dixon-Coles | Elo (1N2) | Double temporalité | Indépendant calibré | Marché (Bet365 pré-clôture) |
|---|---|---|---|---|---|---|
| L1 | 0,9948 / 0,6843 / 0,6909 | 0,9959 / 0,6843 / 0,6903 | 0,9958 | = champion | 0,9948 / 0,6828 / 0,6879 | 0,9801 / 0,6767 / – |
| LL | 0,9764 / 0,6730 / 0,6863 | 0,9767 / 0,6730 / 0,6862 | 0,9733 | = champion | 0,9727 / 0,6727 / 0,6835 | 0,9578 / 0,6643 / – |
| PL | 0,9904 / 0,6795 / 0,6865 | 0,9897 / 0,6795 / 0,6870 | 0,9893 | = champion | 0,9886 / 0,6781 / 0,6848 | 0,9724 / 0,6718 / – |
| SA | 0,9848 / 0,6902 / 0,6930 | 0,9831 / 0,6902 / 0,6931 | 0,9850 | = champion | 0,9799 / 0,6898 / 0,6931 | 0,9677 / 0,6832 / – |
| BUN | 0,9948 / 0,6577 / 0,6702 | 0,9920 / 0,6577 / 0,6696 | 0,9928 | = champion | 0,9908 / 0,6562 / 0,6687 | 0,9719 / 0,6487 / – |
| **Tous** | 0,9877 / 0,6775 / 0,6859 | 0,9870 / 0,6775 / 0,6858 | 0,9867 | = champion | **0,9848 / 0,6766 / 0,6841** | 0,9695 / 0,6696 / – |

Écarts appariés (tous championnats) :

- Dixon-Coles − Poisson : 1N2 −0,00074 (z = −1,95), BTTS −0,00016 (z = −0,86), O/U identique par construction.
- Elo − Poisson (1N2) : −0,00103 (z = −0,61).
- **Double temporalité** : η = 0 sélectionné sur validation aux trois horizons (grille demi-vie courte 45 / 60 / 90 j, η ≤ 0,5) ; la log-loss de validation croît avec η (0,78623 à η = 0, 0,79036 à η = 0,5). Identique au champion sur le test. **Résultat négatif.**
- **Indépendant calibré − Poisson** : 1N2 −0,00294 (z = −3,15), O/U −0,00097 (z = −1,98), BTTS −0,00176 (z = −2,82).
- **Indépendant calibré − marché** : 1N2 +0,01523 (z = +9,36), O/U +0,00700 (z = +6,10). Le marché reste nettement meilleur.
- **Avec marché calibré − marché** : 1N2 −0,00061 (z = −1,67), O/U −0,00021 (z = −1,09) : non significatif. Le marché prend 100 % du poids : ce consensus est le marché recalibré.

Poids appris (validation, sans marché) : 1N2 Dixon-Coles 0,71 / Elo 0,29 / Poisson 0 ; O/U Poisson 0,5 / Dixon-Coles 0,5 (identiques sur ce marché) ; BTTS Dixon-Coles 1.

## 3. Calibration (ECE, 10 classes, test)

| Marché | Poisson | Indépendant brut | Indépendant calibré | Marché | Avec marché calibré |
|---|---|---|---|---|---|
| 1N2 | 0,0118 | 0,0093 | **0,0053** | 0,0091 | 0,0089 |
| O/U 2,5 | 0,0109 | 0,0109 | **0,0085** | 0,0143 | 0,0089 |
| BTTS | 0,0093 | 0,0109 | **0,0020** | – | – |

Températures de Platt (validation) : 0,70 à 0,83 sur O/U et BTTS (nos modèles sont surconfiants), proches de 1 sur le marché.

## 4. Retrait de marge (1N2, écart à la méthode multiplicative)

| Série / phase | Additive | Power | Shin |
|---|---|---|---|
| Bet365 clôture | −0,00104 (z −3,1) | −0,00102 (z −2,9) | −0,00085 (z −3,5) |
| Bet365 pré-clôture | −0,00088 (z −2,6) | −0,00087 (z −2,4) | −0,00074 (z −3,0) |
| Pinnacle clôture | −0,00060 (z −2,8) | −0,00055 (z −2,4) | −0,00048 (z −3,0) |
| Moyenne clôture | −0,00086 (z −2,9) | −0,00082 (z −2,6) | −0,00070 (z −3,2) |

O/U 2,5 : écarts −0,0001 à −0,0002, |z| < 1,4.

## 5. Bootstrap temporel (300 tirages, semaines UTC, graine 42, quantile 0,1, ≥ 285 succès)

Gain de Log-Loss de l'indépendant calibré sur Poisson, quantile 0,1 / moyenne. 300/300 succès partout, **15 PASS sur 15**.

| | 1N2 | O/U 2,5 | BTTS |
|---|---|---|---|
| L1 | 0,00018 / 0,00215 | 0,00219 / 0,00313 | 0,00333 / 0,00465 |
| LL | 0,00373 / 0,00530 | 0,00085 / 0,00196 | 0,00305 / 0,00457 |
| PL | 0,00251 / 0,00448 | 0,00216 / 0,00299 | 0,00219 / 0,00327 |
| SA | 0,00472 / 0,00641 | 0,00098 / 0,00180 | 0,00050 / 0,00146 |
| BUN | 0,00498 / 0,00674 | 0,00185 / 0,00273 | 0,00178 / 0,00310 |

Verdict conditionnel aux choix figés (hyperparamètres, Elo, poids, calibration) ; les gains moyens dépassent l'écart direct du test (Poisson se dégrade plus que le mélange sous rééchantillonnage). Cas fragiles : L1 1N2 (égalité sur le test), SA BTTS. Résultats identiques quel que soit le nombre de workers (vérifié 1 vs 3, 300 tirages en 796 s sur 9 workers).

## 6. Simulation FIXED_UNIT (P = indépendant calibré, P_bas = quantile bootstrap 0,1, min_ev 2,5 %)

Offres : cotes brutes Bet365 et Pinnacle pré-clôture, meilleure offre au-dessus du plancher exact (fractions `BigInt`), 1 pari maximum par match.

| | Matchs | Paris | Gagnés | NO_BET | SKIP | Net (unités) | ROI | Cote moy. | z |
|---|---|---|---|---|---|---|---|---|---|
| **Tous** | 7 594 | 3 495 | 1 018 | 3 679 | 420 | **−413,4** | **−11,8 %** | 4,07 | −4,53 |
| L1 | 1 379 | 556 | 162 | 753 | 70 | −33,3 | −6,0 % | 4,13 | −0,85 |
| LL | 1 649 | 790 | 237 | 767 | 92 | −107,5 | −13,6 % | 3,89 | −2,29 |
| PL | 1 631 | 815 | 223 | 742 | 74 | −107,6 | −13,2 % | 4,40 | −2,41 |
| SA | 1 641 | 772 | 239 | 771 | 98 | −80,7 | −10,5 % | 3,86 | −1,98 |
| BUN | 1 294 | 562 | 157 | 646 | 86 | −84,3 | −15,0 % | 4,10 | −2,25 |
| 1N2 | – | 2 587 | 649 | – | – | −371,6 | −14,4 % | 4,64 | −4,35 |
| O/U 2,5 | – | 908 | 369 | – | – | −41,8 | −4,6 % | 2,47 | −1,27 |

SKIP : 420 matchs avec moins de 285 tirages réussis (P_bas indéfini). Aucun pari BTTS (pas de cotes). Résultat **nettement négatif et significatif** : l'EV apparente vient d'un modèle moins bon que le marché, qui sélectionne surtout des outsiders (cote moyenne 4,6 en 1N2).

## 7. Décision d'activation

| Composant | Décision |
|---|---|
| Retrait de marge Shin | **Activé comme référence de marché de comparaison** (gain significatif et le plus stable en 1N2) ; la méthode multiplicative reste calculée et archivée. Impact O/U nul. |
| Double temporalité | **Non activée** (η = 0 retenu). Code conservé en challenger. |
| Consensus indépendant calibré (`independentProbability`) | **Activé comme sortie probabiliste indépendante** : meilleur que Poisson sur les trois marchés, calibration nettement meilleure, bootstrap PASS 15/15. Reste très inférieur au marché. |
| Consensus avec marché (`consensusProbability`) | **Archivé, non activé** : équivalent au marché recalibré ; ne doit jamais servir à estimer un avantage contre le marché (circularité). |
| Sélections et simulation FIXED_UNIT | **Aucune activation de sélection** : ROI −11,8 % (z = −4,5). Les listes de sélection restent vides en production. |
| Exposition dynamique | **Non implémentée** : formule `s_i = min(1, K max_stake_per_bet)` toujours en arbitrage ; les deux `min(1, …)` sont inchangés. |
| Prédiction publiée (Étape 1) | Inchangée tant que l'activation ci-dessus n'est pas validée : champion Poisson. Le passage à `independentProbability` en production est une décision à valider. |

## 8. Écarts et dettes

1. xG, méthode hybride et ajustement par scénario : bloqués (aucune source gratuite autorisée couvrant la saison courante).
2. Rapprochement intersaison vers la moyenne (renouvellement d'effectif) : non fait, pas de données d'effectif.
3. Pondération des matchs avec carton rouge avant 60 min : impossible (minute absente des CSV).
4. Elo non réestimé dans le bootstrap (notes séquentielles).
5. Aucun résultat `STRICT` : cotes CSV non horodatées ; une évaluation prospective (prédictions publiées puis notées) est nécessaire avant toute décision de mise.
6. Coût : comparaison complète 762 s et 2,0 Go ; bootstrap 796 s et 3,3 Go (9 workers).
7. Séries de consensus stockées sous la famille `POISSON` (pas de migration) ; une famille dédiée serait plus lisible.

Arrêt avant l'Étape 3.
