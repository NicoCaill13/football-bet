# Moteur de pronostics pré-match V1.0

Spécification : [`docs/spec-v1.md`](docs/spec-v1.md).

Moteur en ligne de commande, sans route HTTP. État par compétition et limites : [`docs/reports/stage-3-report.md`](docs/reports/stage-3-report.md).

## Mise en route

- Node 26 LTS (`.nvmrc`), npm, Docker.
- Un fichier `.env` local, jamais commité, avec :
  - `ENGINE_DATABASE_URL` : base PostgreSQL du moteur ;
  - `FOOTBALL_DATA_ORG_API_KEY` : requis par `engine:sync-fixtures` uniquement.
  - `API_FOOTBALL_KEY` : requis par `engine:import-api-football`, `engine:import-cup-calendars` et `engine:collect-odds` uniquement.

```bash
npm ci
npm run engine:db:up
npm run engine:prisma:generate
```

`engine:db:up` démarre une base vide au premier lancement : son schéma vient des migrations.

## Commandes

Options après `--`, par exemple `npm run engine:report -- --days 8`.

| Commande | Rôle |
|---|---|
| `engine:db:up`, `engine:db:down` | Démarre ou arrête la base locale, données conservées |
| `engine:prisma:generate` | Génère le client Prisma du moteur |
| `engine:migrate:status` | Affiche les migrations en attente |
| `engine:migrate:deploy`, `engine:migrate:dev` | Modifient le schéma : **sur autorisation explicite uniquement** |
| `engine:import-history` | Importe des CSV football-data.co.uk déjà présents sur le disque |
| `engine:resolve-identities` | Traite la file des identités de clubs |
| `engine:sync-fixtures` | Synchronise calendriers et résultats terminés depuis football-data.org |
| `engine:import-api-football` | Importe des saisons passées depuis API-Football, sur demande : [`docs/api-football-import.md`](docs/api-football-import.md) |
| `engine:store-match-details` | Enregistre les xG et cartons rouges déjà archivés, sans appel réseau : [`docs/api-football-storage.md`](docs/api-football-storage.md) |
| `engine:import-cup-calendars` | Enregistre les dates des matchs de coupe et d'Europe, sans score, sur demande : [`docs/api-football-storage.md`](docs/api-football-storage.md) |
| `engine:collect-odds` | Relève les cotes d'avant-match du jour et du lendemain, en observation : [`docs/pre-match-odds.md`](docs/pre-match-odds.md) |
| `engine:link-odds-clubs` | Relie les clubs des cinq championnats à API-Football, sur demande : [`docs/pre-match-odds.md`](docs/pre-match-odds.md) |
| `engine:predict-upcoming` | Publie les prédictions pré-match des 8 prochains jours |
| `engine:report` | Restitue les prédictions publiées, en lecture seule |
| `engine:evaluate-published` | Compare les prédictions publiées aux résultats réels, en lecture seule |
| `engine:backtest-poisson` | Backtest du modèle Poisson |
| `engine:compare-models` | Compare les modèles et le consensus |
| `engine:bootstrap` | Bootstrap temporel du consensus, en lecture seule |
| `engine:simulate` | Simulation à mise fixe, en lecture seule |
| `engine:evaluate-ucl` | Évaluation UCL, en lecture seule. Ne plus utiliser `--unlock-test` pour choisir un réglage |
| `engine:news-deposit` | Aperçu d'une actualité locale ; archive seulement avec `--confirm` |
| `engine:news-verify` | Compare les textes stockés à la base |
| `engine:news-report` | Affiche les faits connus à un instant donné |
| `engine:news-remove` | Supprime un texte, et ses faits avec `--with-facts` |

Rien n'est automatisé : chaque commande se lance à la main.

## Garde-fous de publication

- `engine:sync-fixtures` traite toutes les compétitions et garde les réponses valides. Si une seule est incomplète, la collecte est `FAILED` et le code de sortie vaut 1. Une réponse est incomplète si elle porte sur une autre saison, contient un match illisible ou en conflit d'identifiant, ou ne confirme pas l'horaire d'un match encore publiable. Si un match est retiré définitivement : [`docs/withdrawn-match.md`](docs/withdrawn-match.md).
- `engine:predict-upcoming` refuse d'écrire si l'arbre Git contient un fichier modifié ou non suivi, ou si la dernière synchronisation football-data.org n'est pas à la fois `COMPLETED`, terminée depuis moins de 26 heures et complète pour la saison en cours.
- `CONSENSUS_INDEPENDENT` est publié en dernier, pour les cinq championnats, **en observation** : Poisson reste la référence. S'il échoue, les prédictions Poisson et UCL sont gardées : avertissement, code de sortie 0 et champ `CONSENSUS_INDEPENDENT` à `FAILED` dans le rapport JSON.
- Ses réglages sont figés, sans cotes. Ils ont été évalués jusqu'à 24 heures avant le match, pas à 8 jours.
- Après une synchronisation partielle (`--competitions FL1`), relancer une synchronisation avec les options par défaut avant de prédire.

## Exploitation quotidienne

Rien n'est planifié : installer un CRON demande une décision explicite.

`scripts/daily.sh` enchaîne synchronisation, prédiction, sauvegarde et rapport, et s'arrête au premier échec avec un code non nul. La sauvegarde suit la prédiction, même si celle-ci échoue en cours de route, pour contenir les prédictions du jour. Elle n'a lieu que si `ENGINE_BACKUP_DIR` est défini : [`docs/engine-backup.md`](docs/engine-backup.md). Hébergement et passages automatiques : [`docs/hosting.md`](docs/hosting.md).

Si un CRON est décidé :

- utiliser un clone dédié, sans fichier non suivi, sur un commit fixe : toute modification bloque la publication ;
- viser 04:30 UTC. Le premier verrou observé en 2026-2027 est à 10:10 UTC ;
- vérifier le fuseau de la machine : `cron` suit en général l'heure locale. Une machine en veille ne rattrape pas l'exécution manquée ;
- définir un `PATH` qui contient `node`, `npm` et `docker`, et garder la sortie dans un journal hors du dépôt.

**Jamais en CRON :** `--unlock-test`, les migrations, `engine:resolve-identities` et `engine:news-*`.

## Évaluation des prédictions publiées

`npm run engine:evaluate-published -- [--competitions PL,LL] [--from 2026-12-26] [--to 2027-02-01] [--report <fichier.json>]`

- Retient la dernière prédiction pré-match de chaque match et la dernière version du résultat. Les matchs écartés sont comptés par motif, sans leurs probabilités.
- Chaque modèle a son propre bloc : deux modèles ne sont jamais additionnés.
- Le consensus est aussi comparé à Poisson, sur les seuls matchs évalués pour les deux. Cette comparaison sert à surveiller, pas à choisir un modèle : un écart de 0,003 demande environ 6 000 matchs.
- La référence est la fréquence des issues dans la même compétition, avec les seuls résultats connus avant la prédiction.
- Aucun verdict sous 100 matchs ou 8 semaines. Une dérive est affichée et inscrite dans le rapport JSON (`driftDetected`), avec un code de sortie 0.

## Actualités, en observation seule

- Aucun effet sur les prédictions : `observationOnly: true`, `weight: 0`. Mode d'emploi et limites : [`docs/news-observation.md`](docs/news-observation.md).
- Les commandes `engine:news-*` sont manuelles, **jamais en CRON** : chaque fait extrait doit être relu.
- La base locale `engine` a reçu la migration `20261224180000_news_observation` le 24 décembre 2026. Sur une autre base, ces commandes échouent tant qu'elle n'y est pas appliquée. Aucune migration ne part sans autorisation.
