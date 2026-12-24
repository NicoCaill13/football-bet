# Étape 3 : audit de couverture UCL

Date de l'audit : 2026-12-24. Issue : #13. Périmètre : `UCL` seule (code fournisseur `CL`).
Base de code : `master` à `ab08cc7`. Aucune donnée n'a été écrite en base pour cet audit.

## 1. Synthèse

- 647 matchs UCL accessibles (saisons 2023 à 2026), 611 terminés, tous avec un score à 90 minutes.
- Périmètre principal (deux clubs du Big Five) : **209 matchs terminés sur 2023-2025**, sous réserve de rattacher Girona. Sans Girona : 205.
- Avec `PPL` et `DED` en contexte : 90 matchs de plus, soit 299. Lot 1b, non autorisé à ce stade.
- `UEL` et `UECL` : **bloquées par le plan**. Aucune prédiction, aucun sync.
- Aucune cote UCL : ni comparaison au marché, ni EV, ni CLV.
- 33 identités à résoudre pour le lot 1a (32 équipes à créer, 1 à rattacher).

## 2. Fournisseur football-data.org (plan gratuit)

| Point vérifié | Constat |
|---|---|
| Compétitions du plan | `BL1`, `BSA`, `CL`, `CLI`, `DED`, `EC`, `ELC`, `FL1`, `PD`, `PL`, `PPL`, `SA`, `WC` |
| `CL` 2023, 2024, 2025, 2026 | HTTP 200 |
| `CL` 2022 | HTTP 403 |
| `PPL`, `DED` 2023 à 2026 | HTTP 200 |
| `PPL`, `DED` 2022 | HTTP 403 |
| Europa League (`EL`), Conference League (code fournisseur `UCL`) | Absentes de la liste du plan. Codes non appelés pendant cet audit ; les HTTP 403 viennent de la sonde citée dans l'issue #13 |
| Cotes | `Activate Odds-Package` sur les 647 matchs : add-on inactif |
| Stade | Champ absent sur les 647 matchs |
| Quota | Limite par minute ; appels espacés de 6,6 s, aucun HTTP 429 |

Collision de codes : en interne, `UCL` désigne la Champions League. Chez le fournisseur, elle s'appelle `CL`, et `UCL` désigne la Conference League.

## 3. Couverture par saison et par phase

« Big Five » : deux clubs du Big Five. « Contexte » : au moins un club `PPL` ou `DED`, l'autre couvert aussi. « Hors couverture » : au moins un club sans championnat accessible. Girona est compté dans le Big Five.

| Saison | Phase | Matchs | Terminés | Big Five | Contexte | Hors couverture | Prolongation / t.a.b. |
|---|---|---|---|---|---|---|---|
| 2023 | GROUP_STAGE | 96 | 96 | 32 | 22 | 42 | 0 |
| 2023 | LAST_16 | 16 | 16 | 10 | 4 | 2 | 2 |
| 2023 | QUARTER_FINALS | 8 | 8 | 8 | 0 | 0 | 1 |
| 2023 | SEMI_FINALS | 4 | 4 | 4 | 0 | 0 | 0 |
| 2023 | FINAL | 1 | 1 | 1 | 0 | 0 | 0 |
| **2023** | **Total** | **125** | **125** | **55** | **26** | **44** | **3** |
| 2024 | LEAGUE_STAGE | 144 | 144 | 51 | 23 | 70 | 0 |
| 2024 | PLAYOFFS | 16 | 16 | 4 | 8 | 4 | 0 |
| 2024 | LAST_16 | 16 | 16 | 8 | 6 | 2 | 2 |
| 2024 | QUARTER_FINALS | 8 | 8 | 8 | 0 | 0 | 0 |
| 2024 | SEMI_FINALS | 4 | 4 | 4 | 0 | 0 | 1 |
| 2024 | FINAL | 1 | 1 | 1 | 0 | 0 | 0 |
| **2024** | **Total** | **189** | **189** | **76** | **37** | **76** | **3** |
| 2025 | LEAGUE_STAGE | 144 | 144 | 51 | 23 | 70 | 0 |
| 2025 | PLAYOFFS | 16 | 16 | 4 | 2 | 10 | 1 |
| 2025 | LAST_16 | 16 | 16 | 12 | 0 | 4 | 1 |
| 2025 | QUARTER_FINALS | 8 | 8 | 6 | 2 | 0 | 0 |
| 2025 | SEMI_FINALS | 4 | 4 | 4 | 0 | 0 | 0 |
| 2025 | FINAL | 1 | 1 | 1 | 0 | 0 | 1 |
| **2025** | **Total** | **189** | **189** | **78** | **27** | **84** | **3** |
| **2026** | **LEAGUE_STAGE** | **144** | **108** | **48** | **20** | **76** | **0** |

Parmi les 48 matchs Big Five de 2026, 37 sont terminés. Le prochain match est le 2027-01-19 à 17:45 UTC.

Les dix paires de championnats du Big Five se rencontrent chaque saison, mais parfois sur 2 matchs seulement. Les écarts entre championnats seront donc peu documentés.

## 4. Score à 90 minutes

Aucun match terminé sans score à 90 minutes. Neuf matchs sont allés au-delà ; tous ont un `regularTime`, et `regularTime + extraTime + penalties` redonne `fullTime`. Six opposent deux clubs du Big Five :

| Date | Phase | Match | 90 min | Aller |
|---|---|---|---|---|
| 2024-03-13 | LAST_16 | Atlético – Inter | 2-1 | 1-0 (Inter à domicile) |
| 2024-04-17 | QUARTER_FINALS | Manchester City – Real Madrid | 1-1 | 3-3 (Real à domicile) |
| 2025-03-11 | LAST_16 | Liverpool – PSG | 0-1 | 0-1 (PSG à domicile) |
| 2025-03-12 | LAST_16 | Atlético – Real Madrid | 1-0 | 2-1 (Real à domicile) |
| 2025-05-06 | SEMI_FINALS | Inter – Barcelone | 3-3 | 3-3 (Barcelone à domicile) |
| 2026-05-30 | FINAL | PSG – Arsenal | 1-1 | match unique |

Les 58 matchs aller de 2023 à 2025 se sont tous terminés à 90 minutes.

## 5. Règles figées

### 5.1. Disponibilité temporelle

- Saisons 2023, 2024 et 2025, match achevé à 90 minutes : résultat `ESTIMATED`, disponible à `kickoff + 150 min` (spec § 2).
- Prolongation ou tirs au but : résultat `OBSERVED` à la date de collecte. Dans le rejeu historique, il n'alimente aucune estimation, mais il sert à noter la prédiction sur `regularTime`. L'exclure de l'évaluation trierait l'échantillon selon le résultat.
- Saison 2026-2027 : toujours `OBSERVED`, y compris pour les matchs débloqués plus tard par une identité. Les 37 résultats déjà en base (collecte du 2026-12-23) ne sont pas réécrits. Ils ne permettent pas de rejouer l'automne 2026 ; ils sont utilisables pour janvier 2027.
- Calendriers 2023 à 2025 : `ESTIMATED` à `kickoff - 7 jours`, comme les calendriers CSV. Le fournisseur ne donne que l'horaire final : un report passé n'est pas détectable.
- Conséquence à signaler : en production, un score à 90 minutes d'un match prolongé devient utilisable après sa collecte réelle, ce que le rejeu historique ne reproduit pas.

### 5.2. Taille d'échantillon effective

- Matchs comptés : championnat national, terminés, disponibles à T.
- T : coup d'envoi UCL − 10 min (horizon principal).
- `N_eff = (Σw)² / Σw²`, `w = exp(−0,0019 × âge en jours)`.
- `SKIP` si l'un des deux clubs est strictement sous 8, sans arrondi. Règle identique à celle du Big Five.

### 5.3. Division et terrain

- Division d'un club : championnat dans lequel il est inscrit pour la saison en cours à la date du match, promus inclus, relégués exclus.
- Terrain neutre : finales uniquement, déclarées dans une configuration par saison faute de stade fournisseur.
- Shakhtar reçoit hors de son stade : à revoir avant toute sortie de `SKIP`.

## 6. Motifs de SKIP

| Motif | Portée constatée |
|---|---|
| Championnat domestique hors plan et hors CSV | 25 clubs. 280 matchs sur quatre saisons (44, 76, 84, 76) |
| Championnat de contexte non branché (`PPL`, `DED`) | 7 clubs. 110 matchs sur quatre saisons (26, 37, 27, 20) |
| Identité non résolue | 33 clubs. Match non stocké tant que l'identité n'est pas validée |
| `N_eff` < 8 | 9 des 26 matchs de contexte de 2023, aucun en 2024 et 2025 (calcul hors moteur). À mesurer par le moteur pour le Big Five |
| Championnats non reliés à T, ou trop peu de confrontations | Seuil à fixer sur 2024, lot 2 |
| `UEL`, `UECL` | Bloquées par le plan |

Détail des 9 matchs de contexte bloqués par `N_eff` en 2023 :

| Date | Match | Club | Matchs joués | `N_eff` |
|---|---|---|---|---|
| 2023-09-20 | Braga – Napoli | Braga | 5 | 4,997 |
| 2023-09-20 | Arsenal – PSV | PSV | 4 | 3,997 |
| 2023-10-03 | Union Berlin – Braga | Braga | 7 | 6,993 |
| 2023-10-03 | Inter – Benfica | Benfica | 7 | 6,993 |
| 2023-10-03 | PSV – Sevilla | PSV | 7 | 6,992 |
| 2023-10-04 | Atlético – Feyenoord | Feyenoord | 7 | 6,992 |
| 2023-10-04 | Porto – Barcelone | Porto | 7 | 6,993 |
| 2023-10-24 | Braga – Real Madrid | Braga | 8 | 7,990 |
| 2023-10-24 | Benfica – Real Sociedad | Benfica | 8 | 7,990 |

## 7. Identités UCL à résoudre

Les colonnes de saison donnent le nombre de matchs UCL du club. Les 15 clubs marqués « oui » sont déjà en file `PENDING` ; les autres y entreront à la synchronisation de 2023 à 2025.

| Id fournisseur | Nom fournisseur | 2023 | 2024 | 2025 | 2026 | Contexte | En file | Décision proposée |
|---|---|---|---|---|---|---|---|---|
| 298 | Girona FC | - | 8 | - | - | Big Five (LL) | non | **Rattacher** à l'équipe existante `Girona` |
| 503 | FC Porto | 8 | - | - | 8 | PPL | oui | Créer |
| 498 | Sporting Clube de Portugal | - | 10 | 12 | 8 | PPL | oui | Créer |
| 1903 | Sport Lisboa e Benfica | 6 | 12 | 10 | - | PPL | non | Créer |
| 5613 | Sporting Clube de Braga | 6 | - | - | - | PPL | non | Créer |
| 674 | PSV | 8 | 12 | 8 | 8 | DED | oui | Créer |
| 675 | Feyenoord Rotterdam | 6 | 12 | - | 8 | DED | oui | Créer |
| 678 | AFC Ajax | - | - | 8 | - | DED | non | Créer |
| 851 | Club Brugge KV | - | 12 | 10 | 8 | - | oui | Créer |
| 610 | Galatasaray SK | 6 | - | 12 | 8 | - | oui | Créer |
| 613 | Fenerbahçe SK | - | - | - | 8 | - | oui | Créer |
| 1887 | FK Shakhtar Donetsk | 6 | 8 | - | 8 | - | oui | Créer |
| 5721 | FK Bodø/Glimt | - | - | 12 | 8 | - | oui | Créer |
| 930 | SK Slavia Praha | - | - | 8 | 8 | - | oui | Créer |
| 7509 | ŠK Slovan Bratislava | - | 8 | - | 8 | - | oui | Créer |
| 1899 | PAE AEK | - | - | - | 8 | - | oui | Créer |
| 2016 | LASK Linz | - | - | - | 8 | - | oui | Créer |
| 5720 | Viking FK | - | - | - | 8 | - | oui | Créer |
| 10233 | Sabah FK | - | - | - | 8 | - | oui | Créer |
| 732 | Celtic FC | 6 | 10 | - | - | - | non | Créer |
| 1871 | BSC Young Boys | 6 | 8 | - | - | - | non | Créer |
| 7283 | FK Crvena Zvezda | 6 | 8 | - | - | - | non | Créer |
| 1877 | FC Red Bull Salzburg | 6 | 8 | - | - | - | non | Créer |
| 1876 | FC København | 8 | - | 8 | - | - | non | Créer |
| 1864 | Royal Antwerp FC | 6 | - | - | - | - | non | Créer |
| 755 | GNK Dinamo Zagreb | - | 8 | - | - | - | non | Créer |
| 907 | AC Sparta Praha | - | 8 | - | - | - | non | Créer |
| 2021 | SK Sturm Graz | - | 8 | - | - | - | non | Créer |
| 611 | Qarabağ Ağdam FK | - | - | 10 | - | - | non | Créer |
| 654 | PAE Olympiakos SFP | - | - | 10 | - | - | non | Créer |
| 3929 | Royale Union Saint-Gilloise | - | - | 8 | - | - | non | Créer |
| 11034 | Paphos FC | - | - | 8 | - | - | non | Créer |
| 10601 | FK Kairat | - | - | 8 | - | - | non | Créer |

Girona doit être rattaché **avant** toute création en lot : `--create-all-without-candidates` créerait un doublon et couperait son historique (228 matchs en base).

Résoudre une identité ne rend pas un club prédictible. Les clubs sans championnat couvert restent en `SKIP` ; leurs matchs sont stockés pour le calendrier et la couverture.

## 8. Contexte `PPL` / `DED` (lot 1b, non autorisé)

- 306 matchs par championnat et par saison, tous terminés de 2023 à 2025, sans score à 90 minutes manquant.
- 49 clubs distincts de 2023 à 2026 (25 et 24), dont 7 déjà dans le tableau du § 7 : **42 identités de plus**.
- Tout le championnat est nécessaire : une force n'a de sens que par rapport à l'ensemble des adversaires.
- Résultats à publier séparément du périmètre Big Five.

## 9. Évaluation prévue (lot 2, non autorisé)

- 2023 pour amorcer, 2024 pour choisir les réglages, 2025 pour un test lu une seule fois. Réestimation à chaque décision sur l'historique admissible avant T.
- Saison 2026-2027 : prospectif uniquement.
- Puissance limitée : en extrapolant la dispersion de l'Étape 2 à 78 matchs, l'erreur type du gain de Log-Loss en 1N2 serait d'environ 0,009, pour un gain observé de 0,003 à l'Étape 2. Un gain modeste ne sera probablement pas démontrable ; à défaut de preuve, le modèle le plus simple est retenu.

## 10. État des autres volets

- Actualités : non démarré. Aucune migration avant le choix des flux et du fournisseur LLM.
- xG : aucune source autorisée, `w = 0`.
- La V1.0 reste complète pour le Big Five seulement.
