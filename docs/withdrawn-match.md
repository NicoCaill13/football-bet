# Débloquer la publication après le retrait d'un match

`engine:sync-fixtures` échoue quand un match encore publiable n'est plus confirmé par le fournisseur. C'est voulu : son horaire n'est plus sûr. Mais si le match est retiré définitivement, la publication reste bloquée pour toutes les compétitions.

## Quand l'utiliser

La synchronisation finit en `FAILED` avec `KNOWN_MATCH_NOT_UPDATED`, et le match est absent de la réponse du fournisseur.

Ne pas l'utiliser pour :

- `MATCH_LINK_CONFLICT`, `SEASON_MISMATCH` ou `UNREADABLE_MATCH` ;
- une inversion domicile / extérieur ;
- un match dont seule la date a changé : attendre la mise à jour du fournisseur.

## 1. Confirmer

Relancer la synchronisation : l'absence peut être passagère. Vérifier ensuite sur le site officiel de la compétition que le match est bien retiré.

La commande n'affiche que le nombre d'anomalies. Pour connaître le match, demander le rapport, dans un fichier hors du dépôt :

```bash
npm run engine:sync-fixtures -- --report /chemin/hors/depot/sync.json
```

Le champ `detail` de l'anomalie donne « Domicile - Extérieur, date ».

## 2. Sauvegarder

Voir [`engine-backup.md`](engine-backup.md).

```bash
scripts/engine-backup.sh
```

## 3. Trouver le match

Lecture seule. Reprendre les noms exacts du rapport.

```bash
docker exec -i football-bet-engine-db psql -X -U engine -d engine \
  -v home='NOM DOMICILE' -v away='NOM EXTERIEUR' <<'SQL'
SELECT m."id" AS match_id, c."code", s."label", v."version", v."status", v."scheduledKickoffAt"
FROM "Match" m
JOIN "Team" h ON h."id" = m."homeTeamId" JOIN "Team" a ON a."id" = m."awayTeamId"
JOIN "Season" s ON s."id" = m."seasonId" JOIN "Competition" c ON c."id" = s."competitionId"
JOIN LATERAL (SELECT * FROM "MatchScheduleVersion" WHERE "matchId" = m."id"
              ORDER BY "version" DESC LIMIT 1) v ON true
WHERE h."name" = :'home' AND a."name" = :'away' AND v."scheduledKickoffAt" > now();
SQL
```

Continuer seulement s'il y a une seule ligne, avec la date du rapport et le statut `SCHEDULED`.

## 4. Ajouter une version `CANCELLED`

Rien n'est modifié ni supprimé : une nouvelle version d'horaire s'ajoute à l'historique. Sa preuve est la dernière réponse reçue du fournisseur, celle où le match manque.

- `match_id` : valeur trouvée à l'étape 3 ;
- `code` : code du fournisseur, parmi FL1, PD, PL, SA, BL1, CL, PPL et DED ;
- `season` : année de début de la saison.

```bash
docker exec -i football-bet-engine-db psql -X -U engine -d engine \
  -v ON_ERROR_STOP=1 --single-transaction \
  -v match_id='MATCH_ID' -v code='PL' -v season='2026' <<'SQL'
INSERT INTO "MatchScheduleVersion" ("id","matchId","version","scheduledKickoffAt","kickoffPrecision",
  "status","isConfirmed","isNeutralVenue","availableAt","availabilityQuality","sourceArtifactId")
SELECT gen_random_uuid(), l."matchId", l."version" + 1, l."scheduledKickoffAt", l."kickoffPrecision",
  'CANCELLED', l."isConfirmed", l."isNeutralVenue", clock_timestamp(), 'OBSERVED', a."artifactId"
FROM (SELECT * FROM "MatchScheduleVersion" WHERE "matchId" = :'match_id'
      ORDER BY "version" DESC LIMIT 1) l
CROSS JOIN (SELECT sac."artifactId" FROM "SourceArtifactCollection" sac
      WHERE sac."collectionId" = (SELECT "id" FROM "SourceCollection" WHERE "kind" = 'API_SYNC'
                                  ORDER BY "startedAt" DESC LIMIT 1)
        AND sac."originalName" LIKE '%/competitions/' || :'code' || '/matches?season=' || :'season' || '%') a
WHERE l."status" = 'SCHEDULED' AND l."scheduledKickoffAt" > clock_timestamp()
RETURNING "matchId", "version", "status", "scheduledKickoffAt";
SQL
```

Attendu : `INSERT 0 1`. Avec `INSERT 0 0`, rien n'est écrit : revoir les trois valeurs, et vérifier que la dernière synchronisation a bien reçu cette compétition.

## 5. Reprendre

```bash
npm run engine:sync-fixtures && npm run engine:predict-upcoming
```

La synchronisation doit finir avec le code 0. Noter la date, le match et la source officielle dans un journal hors du dépôt.

## Si le match réapparaît

Rien à faire : la synchronisation suivante ajoute une version `SCHEDULED`.
