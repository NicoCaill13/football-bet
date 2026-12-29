# Cotes d'avant-match, en observation (issue #82)

`engine:collect-odds` relève les cotes de Pinnacle et de Bet365 chez API-Football. **Aucun modèle, aucune prédiction et aucune décision ne les lit.** Les backtests ne voient que les cotes des CSV football-data.co.uk.

## Ce qui est relevé

- L1, LL, PL, SA et BUN : matchs du jour et du lendemain (UTC) dont le verrou n'est pas atteint. Le plan gratuit ne montre que d'hier à demain. Un match est donc normalement relevé deux fois.
- 1N2, plus/moins de **2,5 buts exactement** et BTTS. Pas d'UCL : le fournisseur n'y donne pas de cotes.
- Pinnacle n'a pas de BTTS. Le manque est affiché, jamais comblé avec un autre opérateur.

## Avant le verrou, toujours

- Seuls les matchs non commencés (`NS`) sont demandés. La réponse de cette recherche n'est pas conservée.
- L'horaire de notre base décide. S'il diffère chez le fournisseur, le match est ignoré et signalé.
- Le verrou est contrôlé à la réception, puis juste avant l'écriture, avec l'horloge de la base.

## Quelle heure est enregistrée

| Donnée                                 | Sens                                                                    |
| -------------------------------------- | ----------------------------------------------------------------------- |
| `SourceArtifact.publishedAt`           | Mise à jour annoncée par le fournisseur, **pour tout le match**         |
| `SourceArtifactCollection.collectedAt` | Heure de chaque relevé : elle seule prouve qu'une cote était disponible |
| `MarketSnapshot.quotedAt`              | Vide : l'heure propre à chaque opérateur est inconnue                   |

Ces heures ne suffisent pas pour une CLV stricte, qui reste `null`.

## Passage automatique

`scripts/daily.sh` fait un relevé par jour, au passage de 08:00 UTC, seulement si `API_FOOTBALL_KEY` est définie. Il passe après la sauvegarde : ses cotes sont donc dans la sauvegarde du lendemain. Un échec n'empêche rien, mais il termine le passage en erreur, ce qui envoie une alerte.

Le programme s'arrête au premier appel refusé, ou à 60 appels. Le jour le plus chargé de 2025-2026 en aurait demandé 46, sur 100 autorisés.

Pour arrêter les relevés : vider `API_FOOTBALL_KEY` dans le `.env` du serveur.

## Relier les clubs

Sans lien, aucune cote ne peut être rattachée. La liste relue est dans `src/application/fixtures/api-football-club-links.ts`.

```bash
npm run engine:link-odds-clubs            # montre, n'écrit rien
npm run engine:link-odds-clubs -- --apply # écrit tout, ou rien
```

À chaque nouvelle saison, mettre à jour la liste et la saison de la commande avec les promus. Aucun club n'est rapproché par son nom.
