# Contexte projet

Moteur de pronostics football pré-match V1.0 en TypeScript strict (Node.js 26 LTS, PostgreSQL, Prisma 5, Jest 30, npm, Docker Compose).
La spécification fait foi dans `docs/spec-v1.md`. Les issues GitHub de lot (#3 à #13) précisent l'ordre et les arbitrages.

# Périmètre cible V1.0

- 8 compétitions déclarées dès le départ : L1, LL, PL, SA, BUN, UCL, UEL, UECL. Identifiants internes indépendants des codes fournisseurs (F1, SP1, E0, I1, D1).
- Marchés : 1N2, Over/Under 2.5, BTTS, sur 90 minutes temps additionnel inclus. Ni prolongation, ni tirs au but, ni qualification, ni live.

# Scope actuel (au 28 décembre 2026)

Livré, voir `docs/reports/` :
- L1, LL, PL, SA, BUN : historique, modèles, prédictions pré-match (Étapes 1 et 2).
- UCL : matchs entre clubs de ces cinq championnats, le reste en `SKIP` (Étape 3). `PPL` et `DED` servent de contexte et ne sont jamais prédites.
- Publié : Poisson (référence sur les cinq championnats) et modèle UCL. `CONSENSUS_INDEPENDENT` est publié en observation sur les cinq championnats, sans cotes, réglages figés.
- Livrés sans être publiés : Dixon-Coles (w = 0), Elo 1N2, consensus avec marché, bootstrap temporel (Worker Threads autorisés pour lui seul), simulation `FIXED_UNIT`.
- Évaluation des prédictions publiées : `engine:evaluate-published`, lecture seule.
- Actualités : dépôt manuel et extraction par règles, en observation seule (`observationOnly: true`, `weight: 0`).

Règles de périmètre :
- Sources : CSV `football-data.co.uk` importés depuis le disque local uniquement (aucun téléchargement automatisé) et `football-data.org`, plan gratuit.
- Références de marché indépendantes : Bet365 (longitudinale), Pinnacle (historique jusqu'à sa disparition), moyenne (descriptive). Aucune substitution silencieuse.
- Aucune logique codée en dur pour une compétition : spécificités en configuration.
- INTERDIT sans autorisation explicite : prédiction ou synchronisation UEL/UECL, xG, coupes de contexte, repos et congestion, appel LLM, collecte RSS, effet des actualités sur les prédictions, abonnement payant.

# Invariants non négociables

1. **Pré-match uniquement** : `lockAt = scheduledKickoffAt - 5 min` (UTC). Admissible uniquement si `now < lockAt` (strict). Vérification atomique à la publication et à chaque restitution. Aucun polling live, jamais.
2. **Moteur numérique pur et déterministe** : zéro accès DB, réseau ou `Date.now()` dans le domaine mathématique. Données, instant de décision `T`, version et config sont passés en entrée.
3. **Architecture** : monolithe modulaire hexagonal (`domain/`, `application/`, `infrastructure/`, `interfaces/`). Ports et adaptateurs autorisés. Entraînements et backtests tournent en CLI. Aucune route HTTP.
4. **Identités et éligibilité** : aucune jointure approximative silencieuse sur les noms d'équipes (`identity_resolution_queue`). Les 4 flags (`eligibleForRating`, `eligibleForGoalModel`, `eligibleForXgModel`, `eligibleForEvaluation`) sont indépendants.
5. **Anti-fuite temporelle** : distinguer `OBSERVED` / `PUBLISHED` / `ESTIMATED`. Ne jamais utiliser `event_at` comme preuve de disponibilité d'un résultat (règle 15h vs 15h55).
6. **Précision numérique** :
   - Estimation statistique en `number` / `Float64Array` (base Helmert orthonormale, L-BFGS Étape A, Brent borné Étape B).
   - **Pénalité L2 nulle** sur les intercepts (`mu_L`, `gamma_L`, etc.) et garde-fou si `N_L <= 1`.
   - Troncature matrice des scores avec masse résiduelle marginale `< 1e-10`. Projection `rho` dans `[max a_m + 1e-6, min b_m - 1e-6]` avant `tau` (jamais d'écrêtage par cellule).
   - Décisions de seuils (`C_min`, EV) en fractions `BigInt` exactes à partir de `Number.toString()` — le parseur doit supporter la notation scientifique (`e-` / `e+`).
   - La simulation de référence est `FIXED_UNIT`. `exposureSimulation` reste désactivée (`enabled: false`) et non implémentée jusqu'à l'Étape 2. Le `min(1, K * max_stake_per_bet)` du § 10 de la spec est en arbitrage (voir la note dans la spec) : ne pas l'implémenter tel quel.

# Qualité attendue

- TypeScript `strict: true` (pas de `any`).
- Tests unitaires obligatoires à chaque module (invariants de la matrice, gradients vs différences finies, `lockAt` avant/à/après, seuils `e=0.09, P=0.50 -> 2.18`).
- Toujours me montrer un plan court et attendre ma validation avant de créer/modifier de gros lots de fichiers.
- Un résultat négatif ou une couverture manquante (ex. pas de cotes BTTS dans les CSV) doit être remonté explicitement, jamais masqué.
- Code et commentaires en anglais, sans emoji. Discussion en français.
