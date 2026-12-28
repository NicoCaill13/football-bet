# Championnats de contexte pour l'UCL

Neuf championnats sont déclarés en plus de `PPL` et `DED`. **Ils ne sont jamais prédits et aucun modèle publié ne les utilise.** Les ajouter au modèle UCL demande sa propre évaluation (#86).

| Code  | Championnat | Phases importées                                                          |
| ----- | ----------- | ------------------------------------------------------------------------- |
| `BEL` | Belgique    | Saison régulière, phase championnat, groupe européen                      |
| `TUR` | Turquie     | Saison régulière                                                          |
| `GRE` | Grèce       | Saison régulière, phase championnat, groupe européen, phase de relégation |
| `AUT` | Autriche    | Saison régulière, phase championnat, phase de relégation                  |
| `NOR` | Norvège     | Saison régulière                                                          |
| `UKR` | Ukraine     | Saison régulière                                                          |
| `CZE` | Tchéquie    | Saison régulière, phase championnat                                       |
| `AZE` | Azerbaïdjan | Saison régulière, en deux moitiés                                         |
| `SVK` | Slovaquie   | Saison régulière, phase championnat                                       |

- Les autres tours sont signalés (`STAGE_NOT_IMPORTED`). Ils contiennent des barrages, parfois contre un club d'une autre division.
- **Norvège** : la saison `2024-2025` contient les matchs de mars à décembre 2024. Elle sert donc à la campagne UCL 2024-2025, automne et printemps compris.
- **Azerbaïdjan** : chaque affiche a lieu deux fois dans le même stade. Le découpage n'est déclaré que pour 2023 et 2024. Pour 2025 et 2026, vérifier d'abord le nombre de clubs : sans découpage, les matchs en trop sont signalés `DUPLICATE_FIXTURE`.

## Relier les clubs avant de créer les autres

**Ne pas commencer par `--create-all-without-candidates`.** Le rapprochement automatique ne propose que Club Brugge et LASK : les autres clubs déjà connus par l'UCL seraient créés en double.

Relier d'abord ces clubs, un par un :

```bash
npm run engine:resolve-identities -- --provider API_FOOTBALL --map 560 --team <identifiant du club en base> --note "<raison>"
```

| Identifiant API-Football | Club en base                |
| ------------------------ | --------------------------- |
| 327                      | FK Bodø/Glimt               |
| 550                      | FK Shakhtar Donetsk         |
| 560                      | SK Slavia Praha             |
| 575                      | PAE AEK                     |
| 611                      | Fenerbahçe SK               |
| 645                      | Galatasaray SK              |
| 656                      | ŠK Slovan Bratislava        |
| 759                      | Viking FK                   |
| 13976                    | Sabah FK                    |
| 553                      | PAE Olympiakos SFP          |
| 556                      | Qarabağ Ağdam FK            |
| 571                      | FC Red Bull Salzburg        |
| 628                      | AC Sparta Praha             |
| 637                      | SK Sturm Graz               |
| 740                      | Royal Antwerp FC            |
| 1393                     | Royale Union Saint-Gilloise |

Les neuf premiers jouent l'UCL 2026-2027. Les sept autres l'ont jouée depuis 2023.

Relire ensuite `--list`, accepter Club Brugge (569) et LASK (1026), puis créer le reste. Cette liste vient des clubs de la saison 2024 : pour une autre saison, comparer à nouveau `--list` aux clubs en base.
