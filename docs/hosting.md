# Hébergement du moteur

**Rien n'est installé par le dépôt.** Hébergeur, canal d'alerte et lieu de la copie externe : #76.

Une seule machine doit publier. Arrêter les passages sur l'ancienne avant d'activer la nouvelle.

## Base de données

| Variable             | Rôle                                                  | Par défaut                                             |
| -------------------- | ----------------------------------------------------- | ------------------------------------------------------ |
| `ENGINE_DB_PASSWORD` | Mot de passe du rôle `engine`                         | Celui du dépôt, public : développement local seulement |
| `ENGINE_DB_RESTART`  | `unless-stopped` relance la base après un redémarrage | `no`                                                   |

- `ENGINE_DB_PASSWORD` n'est lu qu'à la **création du volume**. Sur une base existante, le mot de passe se change dans PostgreSQL.
- Reporter le mot de passe dans `ENGINE_DATABASE_URL`, en encodant les caractères spéciaux.

## Passages automatiques

Deux unités systemd sont fournies dans `deploy/systemd/` : un service qui lance `scripts/daily.sh`, et un minuteur à 04:30 et 08:00 UTC.

1. Adapter `User`, `WorkingDirectory`, `ExecStart` et `PATH` à la machine. L'utilisateur doit pouvoir lancer `docker`.
2. Créer `/etc/football-bet/engine.env`, lisible par cet utilisateur seul :

   ```ini
   ENGINE_BACKUP_DIR=/var/backups/football-bet
   ENGINE_BACKUP_KEEP=14
   ```

3. Vérifier puis essayer une fois à la main :

   ```bash
   systemd-analyze verify /etc/systemd/system/football-bet-engine.*
   sudo systemctl start football-bet-engine.service
   journalctl -u football-bet-engine.service
   ```

4. Activer le minuteur : `sudo systemctl enable --now football-bet-engine.timer`.

Un passage manqué est rattrapé au démarrage suivant. Au-delà d'une heure, le passage est arrêté. Deux passages ne se chevauchent pas.

## Reste à faire après les décisions de #76

- Envoi automatique du dump hors de la machine.
- Alerte en cas d'échec du service.
