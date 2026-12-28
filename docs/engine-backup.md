# Sauvegarde et restauration de la base `engine`

Rien n'est automatisé. Les deux scripts lisent seulement la base `engine`.

## Sauvegarder

```bash
ENGINE_BACKUP_DIR=/chemin/hors/depot \
ENGINE_BACKUP_COPY_DIR=/Volumes/autre-disque/engine \
scripts/engine-backup.sh
```

- `ENGINE_BACKUP_DIR` est obligatoire et doit être hors du dépôt.
- `ENGINE_BACKUP_COPY_DIR` est facultatif : sans lui, la sauvegarde reste sur un seul disque. Le dossier doit déjà exister, pour qu'un disque débranché provoque un échec.
- Le script écrit un dump lisible par vous seul et son empreinte SHA-256, puis vérifie la copie.
- Par défaut, il ne supprime jamais d'ancien dump. Taille observée : environ 98 Mo.
- `ENGINE_BACKUP_KEEP=14` garde les 14 dumps valides les plus récents dans chaque dossier. La suppression n'a lieu qu'après une sauvegarde réussie et copiée. Un dump sans empreinte valide n'est ni compté ni supprimé : il est signalé.

## Vérifier une sauvegarde

```bash
scripts/engine-verify-backup.sh /chemin/engine-<date>.dump
```

Le script restaure le dump dans un conteneur jetable, puis compare chaque table à la base actuelle. À lancer juste après la sauvegarde : si la base a changé entre-temps, il affiche des différences normales.

## Restaurer après un incident

**Opération manuelle, jamais en CRON.** Elle crée une base à côté de l'ancienne, sans rien effacer.

```bash
docker exec football-bet-engine-db createdb -U engine engine_restored
docker exec -i football-bet-engine-db pg_restore -U engine -d engine_restored \
  --no-owner --no-privileges --exit-on-error < /chemin/engine-<date>.dump
```

Vérifier ensuite `engine_restored`, puis faire pointer `ENGINE_DATABASE_URL` dessus. L'ancienne base se supprime à la main, une fois la nouvelle validée.

## Sur le serveur

Une sauvegarde après chaque passage, six dumps gardés, sur la même machine que la base. Limite et réglages : [`hosting.md`](hosting.md).
