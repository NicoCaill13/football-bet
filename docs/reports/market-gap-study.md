# Écart au marché sur les archives (issue #71)

Date : 28 décembre 2026. Lecture seule, aucune donnée ni cote nouvelle.

## Conclusion

**L'écart est réparti partout.** Aucun découpage testé ne le concentre : ni championnat, ni période de saison, ni promus. Un réglage ciblé du modèle actuel n'est pas la piste prioritaire. L'hypothèse à tester ensuite est une **information manquante**, en commençant par les xG (#86).

Cette étude est **exploratoire** : les saisons 2022-2027 avaient déjà été consultées. Elle produit des hypothèses, pas des réglages.

## Méthode

- Consensus sans cotes archivé (`32360f2`), horizon H-10 min, 7 594 matchs.
- Marché : Bet365 pré-clôture, marge retirée par la méthode multiplicative, comme dans l'étape 2.
- Écart = Log-Loss du consensus moins Log-Loss du marché. **Positif : le marché est meilleur.**
- Intervalles à 95 %, erreurs types par semaine UTC. Q mesure l'hétérogénéité entre groupes, à comparer au seuil à 5 %. Il suppose les groupes indépendants, ce qui n'est qu'approché.
- Contrôle : l'écart global retrouve celui de l'étape 2, +0,0152 (z = 9,4) et +0,0070 (z = 6,1).

## Par championnat

| | Matchs | 1N2 | O/U 2,5 |
|---|---|---|---|
| L1 | 1 379 | +0,0146 ± 0,0073 | +0,0061 ± 0,0061 |
| LL | 1 649 | +0,0149 ± 0,0069 | +0,0084 ± 0,0049 |
| PL | 1 631 | +0,0162 ± 0,0076 | +0,0063 ± 0,0044 |
| SA | 1 641 | +0,0123 ± 0,0072 | +0,0066 ± 0,0048 |
| BUN | 1 294 | +0,0189 ± 0,0085 | +0,0075 ± 0,0052 |
| Q (seuil 9,5) | | 1,5 | 0,5 |

## Par période de saison

Matchs déjà joués par l'équipe qui en a joué le moins.

| | Matchs | 1N2 | O/U 2,5 |
|---|---|---|---|
| 0 à 4 | 1 077 | +0,0104 ± 0,0074 | +0,0073 ± 0,0053 |
| 5 à 9 | 1 110 | +0,0146 ± 0,0081 | +0,0059 ± 0,0057 |
| 10 à 18 | 2 006 | +0,0180 ± 0,0068 | +0,0083 ± 0,0042 |
| 19 à 28 | 1 933 | +0,0112 ± 0,0061 | +0,0087 ± 0,0035 |
| 29 et plus | 1 468 | +0,0208 ± 0,0074 | +0,0035 ± 0,0069 |
| Q (seuil 9,5) | | 6,1 | 2,2 |

Le début de saison n'est pas plus mauvais que le reste. La règle `N_eff >= 8` en écarte déjà les cas les plus fragiles.

## Promus

Équipe absente du championnat la saison précédente.

| | Matchs | 1N2 | O/U 2,5 |
|---|---|---|---|
| Sans promu | 5 694 | +0,0143 ± 0,0036 | +0,0066 ± 0,0024 |
| Avec promu, 0 à 9 matchs joués | 427 | +0,0111 ± 0,0132 | +0,0065 ± 0,0125 |
| Avec promu, 10 matchs ou plus | 1 473 | +0,0202 ± 0,0069 | +0,0086 ± 0,0057 |
| Q (seuil 6,0) | | 2,6 | 0,4 |

**Aucune conclusion sur les promus en début de saison** : 427 matchs, intervalle trop large, et beaucoup de matchs exclus par `N_eff`.

## Contrôles supplémentaires

- **Par saison :** Q = 4,8 en 1N2 et 5,0 en O/U (seuil 9,5). L'écart est positif dans les cinq saisons.
- **Par force du favori :** Q = 7,6 en 1N2 et 2,9 en O/U (seuil 7,8). Le creux en 1N2 pour les favoris entre 55 et 65 % (+0,0071) reste sous le seuil : à ne pas exploiter.

## Ce que l'étude ne montre pas

- **Petits écarts entre groupes.** Avec des intervalles de ± 0,007 par championnat, une différence de moins de 0,010 environ entre deux championnats passerait inaperçue. « Pas de concentration visible » ne veut pas dire « écarts égaux ».
- **La cause.** Blessures, compositions et xG ne sont **pas mesurables** avec les données actuelles.

## Un indice sur l'information manquante

Selon la [notice de football-data.co.uk](https://www.football-data.co.uk/notes.txt), les cotes pré-clôture sont relevées le vendredi après-midi pour le week-end, et le mardi après-midi pour la semaine. Le consensus, lui, est évalué 10 minutes avant le match.

Le marché est donc devant avec des informations souvent **plus anciennes** que les nôtres. Les compositions officielles, publiées après ces relevés, n'expliquent pas cet écart. Restent notamment la qualité des occasions, les absences connues à l'avance et la valeur des effectifs. L'heure exacte des relevés n'est pas dans les fichiers : c'est un indice, pas une preuve.

## Suite recommandée

1. **Tester d'abord les xG par équipe**, selon le protocole de #86 : c'est l'information manquante dont une source est déjà identifiée.
2. **Absences connues à l'avance :** les blessures d'API-Football ne sont pas horodatées. Seule une collecte prospective serait utilisable.
3. **Ne pas régler** le modèle par championnat, période ou promus sur ces archives.
4. **Cotes payantes (#72) :** elles mesureraient mieux l'écart, sans le réduire. Cette étude ne justifie pas de les acheter.

Tout changement devra être confirmé sur des matchs futurs.
