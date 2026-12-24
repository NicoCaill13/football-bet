# Étape 2 (issue #12) : rapport d'ablation et de calibration, décision d'activation

Date : 2026-12-23. Branche : `feature/pre-match-engine-stage-2`. Base : `engine` (22 333 matchs, Big Five).

**Résultats officiels : moteur `87dddf5bf5056b5eb960f2c1ac5e1cfc283ae2a0` (arbre propre)**, données `cef73695…37c6`, configuration `39e7c158…5940`. Les rapports produits sur l'ancien code (`de8cd2f-dirty`, `0885836`) sont caducs.

## Protocole commun

- Validation : saisons 2019-2020 à 2021-2022 (sélection des grilles, poids du consensus, calibration de sortie).
- Test : saisons suivantes, **périmètre constant de 7 594 matchs** à l'horizon principal H-10 min (L1 1 379, LL 1 649, PL 1 631, SA 1 641, BUN 1 294), N_eff ≥ 8.
- Périmètre `ESTIMATED_SIMULATION` : disponibilités reconstruites, cotes CSV non horodatées. Le périmètre `STRICT` reste vide (aucune cote horodatée à T) : **aucun résultat de ce rapport n'est un résultat prospectif**.
- Comparaisons appariées par semaine UTC (z), Log-Loss en métrique principale.
- Reproduction (refusée sur arbre modifié sauf `--allow-dirty`) :
  ```bash
  npm run engine:compare-models -- --persist-models CONSENSUS_INDEPENDENT,CONSENSUS_WITH_MARKET --report compare.json
  npm run engine:bootstrap -- --comparison compare.json --workers 3 --report bootstrap.json
  npm run engine:simulate -- --bootstrap bootstrap.json --report simulate.json
  ```
- La comparaison `champion-challenger-v6` donne des métriques identiques, champ par champ, à l'exécution précédente (`v5`) : seules la persistance et les versions ont changé.

## 0. Archivage (spec 9.1)

Migration `20261223100000_consensus_model_families` (ajout de deux valeurs à `ModelFamily`, rien d'autre). Écrit dans `engine`, immuable :

| Famille | Version de modèle | Moteur | Prédictions |
|---|---|---|---|
| `CONSENSUS_INDEPENDENT` (`independentProbability`) | `consensus-v1-independent` | `87dddf5` | 15 188 (validation + test, 1N2 / O-U / BTTS) |
| `CONSENSUS_WITH_MARKET` (`consensusProbability`) | `consensus-v1-with-market` | `87dddf5` | 15 188 |

`DUAL_TEMPORAL` n'est pas persisté : η = 0 reproduit exactement le champion (écarts appariés nuls) ; sa version est tracée dans le rapport de comparaison.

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

Version `bootstrap-run-v2` : N_eff de Kish compté sur les copies ((Σ k w)² / Σ k w²), **Elo réestimé à chaque tirage** (résultat d'une semaine tirée k fois appliqué k fois, calibration ordered-logit glissante recalculée), causes d'exclusion tracées. Restent figés : hyperparamètres, poids du consensus, calibration de sortie.

Gain de Log-Loss de l'indépendant calibré sur Poisson, quantile 0,1 / moyenne. 300/300 tirages valides partout. **13 PASS sur 15 ; FAIL en 1N2 pour L1 et PL.**

| | 1N2 | O/U 2,5 | BTTS |
|---|---|---|---|
| L1 | **−0,00402 / −0,00180 FAIL** | 0,00238 / 0,00329 | 0,00348 / 0,00477 |
| LL | 0,00061 / 0,00207 | 0,00076 / 0,00187 | 0,00319 / 0,00465 |
| PL | **−0,00166 / 0,00009 FAIL** | 0,00217 / 0,00298 | 0,00221 / 0,00331 |
| SA | 0,00147 / 0,00306 | 0,00109 / 0,00188 | 0,00056 / 0,00155 |
| BUN | 0,00069 / 0,00274 | 0,00206 / 0,00294 | 0,00184 / 0,00311 |

Changement par rapport à l'ancien bootstrap (15/15) : réestimer Elo dans chaque tirage propage son incertitude au 1N2 (poids Elo 0,29) ; le gain 1N2 baisse partout et devient négatif ou nul en L1 et PL. L'ancien verdict était optimiste.

Périmètre évalué par tirage (gain calculé dessus) : moyenne 99,4 % du périmètre de base, minimum 97,2 % (L1 1 340 / 1 379). Seule cause d'exclusion : `NEFF_BELOW_MIN` (13 339 exclusions match × tirage sur 2 278 200) ; aucune exclusion Dixon-Coles, Elo ou ajustement.

Succès par match : 7 277 à 300/300, 217 entre 250 et 299, 100 entre 100 et 249, **174 sous 285, aucun à 0** (contre 420 et 8 avant correction du N_eff).

Reproductibilité : empreinte du résultat `8cc2142e…51c4` **identique avec 1 worker (7 473 s) et 3 workers (1 529 s)** sur les 300 tirages.

## 6. Simulation FIXED_UNIT (P = indépendant calibré, P_bas = quantile bootstrap 0,1, min_ev 2,5 %)

Offres : cotes brutes Bet365 et Pinnacle pré-clôture, meilleure offre au-dessus du plancher exact (fractions `BigInt`), 1 pari maximum par match.

| | Matchs | Paris | Gagnés | NO_BET | SKIP | Net (unités) | ROI | Cote moy. | z |
|---|---|---|---|---|---|---|---|---|---|
| **Tous** | 7 594 | 2 736 | 834 | 4 684 | 174 | **−330,0** | **−12,1 %** | 3,88 | −4,18 |
| L1 | 1 379 | 425 | 128 | 926 | 28 | −60,5 | −14,2 % | 3,83 | −2,04 |
| LL | 1 649 | 637 | 197 | 975 | 37 | −86,6 | −13,6 % | 3,63 | −2,40 |
| PL | 1 631 | 637 | 184 | 957 | 37 | −71,2 | −11,2 % | 4,32 | −1,82 |
| SA | 1 641 | 610 | 197 | 996 | 35 | −64,1 | −10,5 % | 3,69 | −1,91 |
| BUN | 1 294 | 427 | 128 | 830 | 37 | −47,6 | −11,2 % | 3,92 | −1,46 |
| 1N2 | – | 1 601 | 379 | – | – | −260,0 | −16,2 % | 4,89 | −3,90 |
| O/U 2,5 | – | 1 135 | 455 | – | – | −70,0 | −6,2 % | 2,46 | −1,98 |

SKIP : 174 matchs (P_bas indéfini, moins de 285 tirages valides), tous tracés dans le rapport avec leurs causes, uniquement `NEFF_BELOW_MIN` (début de saison, promus). Aucun pari BTTS (pas de cotes). Résultat **nettement négatif et significatif** : l'EV apparente vient d'un modèle moins bon que le marché, qui sélectionne surtout des outsiders (cote moyenne 4,9 en 1N2). Le P_bas plus large (Elo réestimé) réduit le nombre de paris sans changer le signe.

## 7. Décision d'activation

| Composant | Décision |
|---|---|
| Retrait de marge Shin | **Activé comme référence de marché de comparaison** (gain significatif et le plus stable en 1N2) ; la méthode multiplicative reste calculée et archivée. Impact O/U nul. |
| Double temporalité | **Non activée** (η = 0 retenu). Code conservé en challenger. |
| Consensus indépendant calibré (`independentProbability`) | **Activé comme sortie indépendante archivée** (famille `CONSENSUS_INDEPENDENT`) : meilleur que Poisson sur le test pour les trois marchés, calibration nettement meilleure. Bootstrap **PASS sur O/U et BTTS dans les 5 championnats, PASS en 1N2 pour LL, SA, BUN, FAIL en 1N2 pour L1 et PL**. Reste très inférieur au marché. |
| Consensus avec marché (`consensusProbability`) | **Archivé (famille `CONSENSUS_WITH_MARKET`), non activé** : équivalent au marché recalibré ; ne doit jamais servir à estimer un avantage contre le marché (circularité). |
| Sélections et simulation FIXED_UNIT | **Aucune activation de sélection** : ROI −12,1 % (z = −4,2). Les listes de sélection restent vides en production. |
| Exposition dynamique | **Non implémentée** : formule `s_i = min(1, K max_stake_per_bet)` toujours en arbitrage ; les deux `min(1, …)` sont inchangés. |
| Prédiction publiée (Étape 1) | Inchangée tant que l'activation ci-dessus n'est pas validée : champion Poisson. Le passage à `independentProbability` en production est une décision à valider ; si elle est prise, le 1N2 de L1 et PL devrait rester sur le champion (bootstrap FAIL). |

## 8. Écarts et dettes

1. xG, méthode hybride et ajustement par scénario : bloqués (aucune source gratuite autorisée couvrant la saison courante).
2. Rapprochement intersaison vers la moyenne (renouvellement d'effectif) : non fait, pas de données d'effectif.
3. Pondération des matchs avec carton rouge avant 60 min : impossible (minute absente des CSV).
4. Bootstrap : hyperparamètres, poids et calibration de sortie restent figés (spec 9.2) ; Elo est désormais réestimé.
5. Aucun résultat `STRICT` : cotes CSV non horodatées ; une évaluation prospective (prédictions publiées puis notées) est nécessaire avant toute décision de mise.
6. Coût : comparaison complète ≈ 13 min ; bootstrap 1 529 s et 1,6 Go (3 workers), 7 473 s et 2,6 Go (1 worker) ; simulation 4 s.

Arrêt avant l'Étape 3.
