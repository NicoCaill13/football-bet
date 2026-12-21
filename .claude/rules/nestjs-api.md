---
paths:
  - "src/**/*.ts"
---

# NestJS API

## Stack
Node.js 24 LTS, npm, NestJS 10 + Express (`@nestjs/platform-express`), TypeScript strict, CommonJS (`module: commonjs`, `target: es2021`).
Aucun alias `@/` n'est configuré : imports relatifs.

## Code legacy gelé : `src/<feature>/`
(common, competitions, elo, fixtures, health, import, injuries, matches, odds, player-impact, prediction, prisma, teams, xg)
- Ne pas modifier ni supprimer sans ticket explicite. Pattern existant : services NestJS injectant `PrismaService`.

## Nouveau moteur : architecture hexagonale
- `src/domain/` : pur. Aucun import NestJS, Prisma, réseau, fs ; pas de `Date.now()`, `new Date()` sans argument, `Math.random()`. Données, instant de décision, configuration et versions passés en entrée.
- `src/application/` : ports orientés usages (HistoricalDataSource, FixtureSource, MatchStore, PredictionStore, IdentityResolver, ExperimentStore, SnapshotReader) et cas d'usage. Ne dépend que du domaine.
- `src/infrastructure/` : adaptateurs (persistance Prisma, fournisseurs, horloge, hachage).
- `src/interfaces/` : `http/` (NestJS) et `cli/` (processus distinct).
- Interdits : un repository par table, GenericRepository, abstraction sans justification.
- Contrats aux frontières du moteur : Zod. Types Prisma jamais exposés au domaine ni dans les réponses HTTP.
- La pureté du domaine et le sens des dépendances sont vérifiés par ESLint (`.eslintrc.cjs`).

## Controllers / Services
- Controllers : couche HTTP uniquement, jamais d'accès DB direct, décorateurs explicites.
- Aucun endpoint ni appel fournisseur live. Restitution soumise au verrou `lockAt` à chaque requête.

## Style
- Fichiers kebab-case, classes PascalCase, méthodes camelCase, constantes UPPER_SNAKE_CASE. 2 espaces, Prettier (`.prettierrc.json`).
- async/await, exceptions NestJS natives côté HTTP, pas de `any`.
