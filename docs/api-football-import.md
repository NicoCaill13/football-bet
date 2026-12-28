# Importer l'historique API-Football

`engine:import-api-football` importe les matchs **terminés** d'une compétition et d'une saison, sur demande seulement. **Ne jamais le planifier.**

## Ce que la commande écrit

| Match                                   | Effet                                                                                                    |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Déjà en base                            | Relié au fournisseur et comparé, **jamais modifié**. Un score différent est signalé (`RESULT_DISAGREES`) |
| Absent, championnat de contexte         | Créé avec son score à 90 minutes, disponibilité `ESTIMATED`                                              |
| Absent, un des cinq championnats        | Signalé (`MATCH_NOT_IN_DATABASE`), jamais créé                                                           |
| Barrages et autres phases non déclarées | Signalés (`STAGE_NOT_IMPORTED`), jamais mélangés à la saison régulière                                   |
| En cours, reporté, arrêté               | Jamais importé                                                                                           |

Exception : un match terminé après prolongation est daté de sa collecte, car sa fin ne peut pas être estimée.

## Déroulé

1. Sauvegarder la base : [`engine-backup.md`](engine-backup.md).
2. Compter les appels, sans rien écrire (un appel par saison) :

   ```bash
   npm run engine:import-api-football -- --competitions PPL --seasons 2023 --details-dir /chemin/hors/depot --dry-run
   ```

3. Lancer la même commande sans `--dry-run`. Au premier passage, les clubs inconnus sont mis en file.
4. Décider des clubs avec `engine:resolve-identities --provider API_FOOTBALL`, puis relancer.

`API_FOOTBALL_KEY` se définit dans `.env`. Elle n'est jamais affichée.

## Options

- `--details-dir` archive aussi les statistiques, événements et compositions, un fichier par match. **La base ne les lit pas encore** : les tables existent, leur remplissage reste à écrire ([`api-football-storage.md`](api-football-storage.md)). Le dossier n'est pas inclus dans la sauvegarde de la base.
- `--group 20` : 20 matchs par appel, avec le plan payant seulement.
- `--max-calls` : 90 par défaut, sous les 100 appels par jour du plan gratuit. Une fois atteint, relancer la même commande : rien n'est téléchargé deux fois.
