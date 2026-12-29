# Hébergement du moteur

Choix du 28 décembre 2026 (#76) : une machine AWS EC2, une alerte Healthchecks.io reçue par Telegram, des sauvegardes gardées sur la même machine.

Une seule machine doit publier. Arrêter les passages sur l'ancienne avant d'activer la nouvelle.

## Limite acceptée

**Les sauvegardes sont sur le même disque que la base.** Elles protègent d'une fausse manœuvre, pas de la perte du disque ou du compte AWS. Dans ce cas, les prédictions publiées sont perdues : elles ne peuvent pas être recalculées. Une erreur découverte après trois jours n'est plus récupérable.

Pour ajouter un second disque plus tard : `ENGINE_BACKUP_COPY_DIR` ([`engine-backup.md`](engine-backup.md)).

## Machine

| Réglage           | Valeur                                                                       |
| ----------------- | ---------------------------------------------------------------------------- |
| Type              | `t4g.medium` (Arm, 4 Go). Un passage utilise environ 770 Mo, plus PostgreSQL |
| Région            | Irlande, `eu-west-1`                                                         |
| Système           | Ubuntu LTS arm64, en UTC                                                     |
| Disque            | gp3 chiffré, 20 Go, **conservé à la suppression de l'instance**              |
| Protection        | Suppression de l'instance interdite, IMDSv2 obligatoire                      |
| Ports entrants    | SSH seulement, depuis votre adresse IP                                       |
| Droits AWS (rôle) | Aucun                                                                        |

PostgreSQL reste sur `127.0.0.1`. Ajouter une alerte de budget au compte.

## Principe

À chaque push sur `master`, une fois les tests verts, la CI construit une image Docker et la publie sur `ghcr.io/nicocaill13/football-bet`. Le serveur la récupère avant chaque passage. **Il ne contient ni le dépôt, ni Node.**

| Dans `/opt/football-bet` | Rôle                                                    |
| ------------------------ | ------------------------------------------------------- |
| `compose.yml`            | Base PostgreSQL et image du moteur                      |
| `.env`                   | Tous les secrets et réglages, lisible par `engine` seul |
| `scripts/`               | Passage quotidien, sauvegarde, vérification, alerte     |

L'image ne contient que le code compilé et ses dépendances. Le commit y est inscrit à la construction et se retrouve dans chaque prédiction.

**Fusionner dans `master` change donc le code du passage suivant.** Une migration doit être appliquée avant de fusionner le code qui en dépend. Pour bloquer une version, mettre `ENGINE_IMAGE_TAG=<commit complet>` dans `.env`.

## Installation

1. Installer Docker, l'utilisateur `engine`, les fichiers et le service. Peut être relancé :

   ```bash
   scripts/server-setup.sh <serveur>
   ```

   Les mots de passe de la base sont générés sur le serveur, dans `.env`, sans être affichés. Un `.env` existant est conservé. Rien n'est démarré.

2. Envoyer les clés football-data.org et API-Football, lues dans le `.env` local, et l'adresse Healthchecks.io. **La clé API-Football active le relevé quotidien des cotes** ([`pre-match-odds.md`](pre-match-odds.md)) :

   ```bash
   scripts/server-secrets.sh <serveur>
   ```

3. Démarrer la base, y restaurer un dump, puis créer le rôle `engine_app` avec le mot de passe du `.env` ([`engine-app-role.md`](engine-app-role.md)).

L'utilisateur `engine` est dans le groupe `docker`, ce qui donne presque les droits `root` : ne rien faire tourner d'autre avec lui.

## Alerte

Dans Healthchecks.io, créer un contrôle avec :

- horaires `OnCalendar`, fuseau UTC, un par ligne : `*-*-* 04:30:00` et `*-*-* 08:00:00`. Seulement ceux qui sont actifs sur le serveur ;
- tolérance de 75 minutes, car un passage peut durer une heure ;
- l'intégration Telegram.

`scripts/notify-run.sh` envoie le résultat après chaque passage, sans journal ni donnée. Une alerte part si un passage échoue, ou si aucun signal n'arrive : serveur éteint, minuteur arrêté, réseau coupé.

L'adresse du contrôle est un secret : toute personne qui la connaît peut envoyer un faux signal de réussite.

## Passages automatiques

Le service systemd lance `scripts/daily.sh`, puis envoie le résultat. Le minuteur est prévu à 04:30 et 08:00 UTC. L'installation les copie sans les activer.

- Essai à la main : `sudo systemctl start football-bet-engine.service`. **Il publie** : pas avant la bascule.
- Journal : `journalctl -u football-bet-engine.service`
- Activation : `sudo systemctl enable --now football-bet-engine.timer`

Six dumps couvrent trois jours avec deux passages par jour, pour environ 600 Mo. Un passage lancé à la main compte aussi.

Un passage manqué est rattrapé au démarrage suivant. Au-delà d'une heure, le passage est arrêté. Deux passages ne se chevauchent pas, à condition de toujours passer par `systemctl start`. Si le registre est injoignable, l'image déjà présente est utilisée.

## Bascule depuis le Mac

1. Dernier passage sur le Mac, code 0, puis dump.
2. Restaurer ce dump dans une base vide du serveur, puis lancer `engine-verify-backup.sh` : contenu identique dans chaque table.
3. Ne plus rien publier depuis le Mac. Garder sa base, sans l'effacer.
4. Un passage avec `systemctl start` : code 0, aucune version `-dirty`, dump lisible, signal reçu.
5. Activer le minuteur avec 04:30 seulement, l'observer une semaine, puis ajouter 08:00.

**Retour arrière :** arrêter le minuteur, restaurer le dernier dump du serveur sur le Mac, puis republier depuis le Mac. Sans cette restauration, les prédictions publiées par le serveur manqueraient.

## Mettre à jour

- **Code :** rien à faire, l'image est récupérée avant chaque passage. Après un passage réussi, les images du moteur qu'elle a remplacées sont supprimées ; la base et les sauvegardes ne sont pas concernées.
- **Fichiers du serveur** (`deploy/`, `scripts/`) : arrêter le minuteur, relancer `scripts/server-setup.sh <serveur>`, puis redémarrer le minuteur. Un passage peut partir aussitôt si un horaire est passé entre-temps.
- **Migration :** autorisation et dump juste avant, puis depuis la machine de développement, par un tunnel SSH vers le port `55432` du serveur, avec le rôle `engine`.
