# Rôle PostgreSQL limité pour le moteur

Aujourd'hui, les commandes se connectent avec `engine`, un superutilisateur : il peut désactiver les déclencheurs d'immuabilité. `docker/engine-db/roles/engine-app.sql` crée `engine_app`, qui ne le peut pas.

**Rien n'est appliqué automatiquement.**

## Mise en place

1. Sauvegarder la base et vérifier la sauvegarde.
2. Créer le rôle et ses droits :

   ```bash
   docker exec -i football-bet-engine-db psql -U engine -d engine \
     -v ON_ERROR_STOP=1 --single-transaction < docker/engine-db/roles/engine-app.sql
   ```

3. Choisir un mot de passe, saisi sans être affiché, puis ouvrir la connexion :

   ```bash
   docker exec -it football-bet-engine-db psql -U engine -d engine \
     -c '\password engine_app' -c 'ALTER ROLE engine_app LOGIN'
   ```

4. Mettre `engine_app` et son mot de passe dans `ENGINE_DATABASE_URL`.

## Migrations

`engine_app` ne peut pas modifier le schéma. Pour `engine:migrate:deploy`, fournir l'URL du rôle `engine` à cette seule commande. Les nouvelles tables reçoivent automatiquement lecture, insertion et mise à jour ; un droit de suppression doit être ajouté à la main.

## Retour arrière

Remettre le rôle `engine` dans `ENGINE_DATABASE_URL`. Aucune donnée n'est modifiée.
