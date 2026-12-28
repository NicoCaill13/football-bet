# Contrôle des quatre matchs UCL avec un club PPL ou DED (issue #81, étape 1)

Date : 28 décembre 2026. Lecture seule, avec les réglages UCL publiés.

## Conclusion

**Garder ces quatre matchs en `SKIP`.** Les contrôles techniques passent, mais les résultats passés ne montrent pas que le modèle est meilleur que de simples fréquences pour ces clubs.

## Contrôles techniques : tous réussis

| Contrôle                                         | Minimum | `PPL` | `DED` |
| ------------------------------------------------ | ------- | ----- | ----- |
| Relié aux cinq championnats                      | Oui     | Oui   | Oui   |
| Confrontations passées avec un autre championnat | 5       | 44    | 40    |

| Coup d'envoi (UTC)     | Match                  | `N_eff` des deux clubs (minimum 8) |
| ---------------------- | ---------------------- | ---------------------------------- |
| 20 janvier 2027, 20:00 | Sporting - Barcelona   | 81,1 et 109,1                      |
| 27 janvier 2027, 20:00 | Man City - Sporting    | 107,8 et 81,1                      |
| 27 janvier 2027, 20:00 | Feyenoord - RB Leipzig | 82,1 et 96,1                       |
| 27 janvier 2027, 20:00 | PSV - Stuttgart        | 82,0 et 95,0                       |

Les 32 autres matchs restants : 11 entre clubs des cinq championnats, 21 avec un club sans championnat en base.

## Qualité passée : non démontrée

L'évaluation hors échantillon existe déjà (étape 3, § 7.2). Écart de Log-Loss avec les fréquences, négatif si le modèle est meilleur :

| Saison                                   | Matchs | Écart (erreur type) |
| ---------------------------------------- | ------ | ------------------- |
| 2024-2025, a servi au choix des réglages | 37     | +0,0245 (0,0217)    |
| 2025-2026                                | 27     | −0,0310 (0,0155)    |
| Moyenne pondérée                         | 64     | +0,0011             |

Les deux saisons se contredisent. Retenir seulement la plus récente reviendrait à choisir le résultat après l'avoir vu. La règle fixée avant la lecture de 2025-2026 excluait d'ailleurs `PPL` et `DED`, quel que soit leur score.

## Suite

- Aucun changement de code.
- L'étude UCL élargie (#86) reprendra ces clubs, avec davantage de championnats.
- Une ouverture avant ces matchs demanderait une décision explicite, contre la règle actuelle.
