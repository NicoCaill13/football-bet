# Hébergement du moteur

**Rien n'est installé par le dépôt.** Choix du 28 décembre 2026 (#76) : une machine AWS EC2, une alerte Healthchecks.io reçue par Telegram, des sauvegardes gardées sur la même machine.

Une seule machine doit publier. Arrêter les passages sur l'ancienne avant d'activer la nouvelle.

## Limite acceptée

**Les sauvegardes sont sur le même disque que la base.** Elles protègent d'une fausse manœuvre, pas de la perte du disque ou du compte AWS. Dans ce cas, les prédictions publiées sont perdues : elles ne peuvent pas être recalculées. Une erreur découverte après trois jours n'est plus récupérable.

Pour ajouter un second disque plus tard : `ENGINE_BACKUP_COPY_DIR` ([`engine-backup.md`](engine-backup.md)).

## Machine

| Réglage           | Valeur                                                                       |
| ----------------- | ---------------------------------------------------------------------------- |
| Type              | `t4g.medium` (Arm, 4 Go). Un passage utilise environ 770 Mo, plus PostgreSQL |
| Région            | Paris, `eu-west-3`                                                           |
| Système           | Ubuntu LTS arm64, en UTC                                                     |
| Disque            | gp3 chiffré, 20 Go, **conservé à la suppression de l'instance**              |
| Protection        | Suppression de l'instance interdite, IMDSv2 obligatoire                      |
| Ports entrants    | SSH seulement, depuis votre adresse IP                                       |
| Droits AWS (rôle) | Aucun                                                                        |

PostgreSQL reste sur `127.0.0.1`. Ajouter une alerte de budget au compte.

## Installation

À faire une fois, avec Docker, le plugin Compose, Git et la version de Node de `.nvmrc`.

1. Créer l'utilisateur et le clone, sur un commit fixe de `master` :

   ```bash
   sudo timedatectl set-timezone UTC
   sudo useradd --create-home --shell /bin/bash engine
   sudo usermod -aG docker engine
   sudo install -d -o engine -g engine /opt/football-bet
   sudo install -d -o engine -g engine -m 700 /var/backups/football-bet
   sudo -iu engine
   git clone https://github.com/NicoCaill13/football-bet.git /opt/football-bet
   cd /opt/football-bet
   git checkout --detach <commit>
   npm ci
   npm run engine:prisma:generate
   ```

   Le groupe `docker` donne presque les droits `root` : ne rien faire tourner d'autre avec cet utilisateur.

2. Créer `/opt/football-bet/.env`, en mode `600`. Les valeurs se saisissent sur le serveur, jamais ailleurs :

   | Variable                    | Rôle                                                                                 |
   | --------------------------- | ------------------------------------------------------------------------------------ |
   | `ENGINE_DB_PASSWORD`        | Mot de passe du rôle `engine`. Lu seulement à la **création du volume**              |
   | `ENGINE_DB_RESTART`         | `unless-stopped` : la base repart après un redémarrage                               |
   | `ENGINE_DATABASE_URL`       | Connexion avec le rôle `engine_app`. Encoder les caractères spéciaux du mot de passe |
   | `FOOTBALL_DATA_ORG_API_KEY` | Clé du fournisseur                                                                   |

   Sans `ENGINE_DB_PASSWORD`, la base prend le mot de passe du dépôt, qui est public.

3. Démarrer la base, restaurer un dump, puis comparer les deux :

   ```bash
   npm run engine:db:up
   docker exec -i football-bet-engine-db pg_restore -U engine -d engine \
     --no-owner --no-privileges --exit-on-error < /chemin/engine-<date>.dump
   scripts/engine-verify-backup.sh /chemin/engine-<date>.dump
   ```

4. Créer le rôle restreint : [`engine-app-role.md`](engine-app-role.md).

## Alerte

Dans Healthchecks.io, créer un contrôle avec :

- horaires `OnCalendar`, fuseau UTC, un par ligne : `*-*-* 04:30:00` et `*-*-* 08:00:00`. Seulement ceux qui sont actifs sur le serveur ;
- tolérance de 75 minutes, car un passage peut durer une heure ;
- l'intégration Telegram.

`scripts/notify-run.sh` envoie le résultat après chaque passage, sans journal ni donnée. Une alerte part si un passage échoue, ou si aucun signal n'arrive : serveur éteint, minuteur arrêté, réseau coupé.

L'adresse du contrôle est un secret : toute personne qui la connaît peut envoyer un faux signal de réussite.

## Passages automatiques

Deux unités systemd sont fournies dans `deploy/systemd/` : un service qui lance `scripts/daily.sh`, puis envoie le résultat, et un minuteur à 04:30 et 08:00 UTC.

1. Copier les unités dans `/etc/systemd/system/`. Adapter `PATH` si Node est installé ailleurs, puis `sudo systemctl daemon-reload`.
2. Créer `/etc/football-bet/engine.env`, propriétaire `engine`, mode `600` :

   ```ini
   ENGINE_BACKUP_DIR=/var/backups/football-bet
   ENGINE_BACKUP_KEEP=6
   ENGINE_HEALTHCHECK_URL=<adresse du contrôle>
   ```

   Six dumps couvrent trois jours avec deux passages par jour, pour environ 600 Mo. Un passage lancé à la main compte aussi.

3. Vérifier, puis essayer une fois à la main. **Cet essai publie** : pas avant la bascule.

   ```bash
   systemd-analyze verify /etc/systemd/system/football-bet-engine.*
   sudo systemctl start football-bet-engine.service
   journalctl -u football-bet-engine.service
   ```

4. Activer le minuteur : `sudo systemctl enable --now football-bet-engine.timer`.

Un passage manqué est rattrapé au démarrage suivant. Au-delà d'une heure, le passage est arrêté. Deux passages ne se chevauchent pas, à condition de toujours passer par `systemctl start`, même à la main.

## Bascule depuis le Mac

1. Dernier passage sur le Mac, code 0, puis dump.
2. Restaurer ce dump dans une base vide du serveur, puis lancer `engine-verify-backup.sh` : contenu identique dans chaque table.
3. Ne plus rien publier depuis le Mac. Garder sa base, sans l'effacer.
4. Un passage avec `systemctl start` : code 0, aucune version `-dirty`, dump lisible, signal reçu.
5. Activer le minuteur avec 04:30 seulement, l'observer une semaine, puis ajouter 08:00.

**Retour arrière :** arrêter le minuteur, restaurer le dernier dump du serveur sur le Mac, puis republier depuis le Mac. Sans cette restauration, les prédictions publiées par le serveur manqueraient.

## Changer de version

```bash
sudo systemctl stop football-bet-engine.timer
systemctl is-active football-bet-engine.service   # attendre « inactive »
sudo -iu engine
cd /opt/football-bet
git fetch origin && git checkout --detach <commit>
npm ci && npm run engine:prisma:generate
git status --short                                # doit être vide
exit
sudo systemctl start football-bet-engine.timer
```

- Une migration demande une autorisation, un dump juste avant, et le rôle `engine` au lieu de `engine_app`.
- Si `deploy/systemd/` a changé, recopier les unités, puis `sudo systemctl daemon-reload`.
- Le rattrapage peut lancer un passage dès le redémarrage du minuteur, si un horaire est passé entre-temps.
