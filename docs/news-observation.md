# Actualités en observation (lot 4a)

Archive locale de faits pré-match (absences, incertitudes, retours). `observationOnly: true`,
`weight: 0` : aucune prédiction, aucun backtest et aucune restitution ne la lit.
Ni réseau, ni LLM, ni RSS.

## Ce qui peut être déposé

| `--rights`           | Document                                                                       | Exigé                               |
| -------------------- | ------------------------------------------------------------------------------ | ----------------------------------- |
| `OWN_NOTE`           | Fiche factuelle rédigée par soi, avec l'URL de la source                       | rien de plus                        |
| `TERMS_ALLOW`        | Texte intégral d'un club ou d'une ligue dont les conditions lues le permettent | URL des conditions, date de lecture |
| `WRITTEN_PERMISSION` | Texte intégral avec accord écrit                                               | référence et date de l'accord       |

Presse, agences, réseaux sociaux et contenus payants sont hors périmètre. L'outil refuse le texte
intégral de la BBC, du Guardian et de l'UEFA ; pour les autres éditeurs, il enregistre la
déclaration du déposant sans pouvoir la contrôler. Ceci n'est pas un avis juridique.

## Commandes

```bash
npm run engine:news-deposit -- --find-team "Lens"
npm run engine:news-deposit -- --store <dir> --file note.txt --team <uuid> \
  --url https://... --published-at 2027-01-10T09:00:00+01:00 --language fr \
  --source CLUB_STATEMENT --rights OWN_NOTE            # aperçu, n'écrit rien
# relire chaque fait face à sa citation, puis relancer avec --confirm
npm run engine:news-verify -- --store <dir>
npm run engine:news-report -- --at 2027-01-11T12:00:00Z
npm run engine:news-remove -- --store <dir> --sha256 <empreinte> --reason PRIVACY --with-facts --confirm
```

Commandes manuelles uniquement, jamais planifiées. Dossier retenu : `../football-bet-artifacts/news`. L'outil refuse un dossier situé dans un dépôt Git.

## Règles

- **Club émetteur** : UUID donné par une personne. `--find-team` liste les clubs dont
  un nom contient les mots cherchés, ou l'inverse, sans choisir. Un sigle absent de la base (« PSG ») ne remonte rien : chercher « Paris ».
- **Match** : il faut un signal, adversaire nommé ou jour cité. Sans signal, le fait reste sans match,
  même si le club n'en a qu'un à venir. Avec signal, il est rattaché si un unique match du club, dans
  les 14 jours, satisfait tous les signaux ; zéro ou plusieurs candidats : sans match.
- **Joueur** : nom brut, aucune résolution d'identité.
- **Expiration**, figée à l'insertion : date annoncée, sinon durée annoncée (borne basse), sinon
  coup d'envoi du match rattaché, sinon fin du jour cité, sinon prochain match connu s'il a lieu
  sous 7 jours, sinon publication + 7 jours. Ce dernier cas couvre un club sans match connu.
- **Fait expiré** : `UNKNOWN`, jamais `AVAILABLE`. Un fait ancien ne redevient pas actif quand le
  suivant expire.
- **Langues** : français et anglais. Les autres sont archivées en `UNSUPPORTED_LANGUAGE`, sans fait.

## Fichiers, sauvegarde et suppression

Les octets n'existent que dans le dossier (`<sha256>.txt`). La base garde l'empreinte du fichier, la
position en octets de chaque citation et l'empreinte de celle-ci, jamais le texte.

Sauvegarder ensemble le dump `engine` et le dossier, puis lancer `news-verify` après restauration :

| Statut               | Sens                                                                              |
| -------------------- | --------------------------------------------------------------------------------- |
| `VERIFIED`           | Fichier et citations intacts                                                      |
| `MISSING`            | Fichier perdu, citations non vérifiables                                          |
| `ALTERED`            | Contenu différent de l'empreinte                                                  |
| `REMOVED`            | Supprimé volontairement, citations non vérifiables                                |
| `REMOVAL_INCOMPLETE` | Supprimé volontairement, mais fichier de nouveau présent : relancer `news-remove` |
| `UNREFERENCED`       | Fichier inconnu de la base                                                        |

`news-remove` supprime le fichier. Sans `--with-facts`, **les noms des joueurs restent en base** : un
effacement pour données de santé exige `--with-facts`, qui supprime aussi les lignes, noms et URL
compris. La suppression vise le texte, donc **tous les dépôts de même empreinte**, y compris venus d'une
autre URL ; sans `--confirm`, la commande les liste et ne supprime rien.
Il reste l'empreinte, la portée, le motif et la date. La commande n'atteint **pas** le fichier
d'origine, les dumps, ni les copies du dossier : les supprimer à la main. Restaurer un dump antérieur
à une suppression efface aussi sa trace : il faut alors relancer la suppression.

## Migration et retour arrière

`20261224180000_news_observation` est additive. Après application :
`npm run engine:prisma:generate`. Le retour arrière manuel
(`prisma/engine/rollback/20261224180000_news_observation.sql`) détruit l'archive des faits ; aucune
table partagée ne contient de ligne d'actualité. Supprimer aussi le dossier si besoin.

## Limites

- Le rappel et la précision des règles ne sont pas mesurés sur de vrais communiqués : la relecture de
  chaque aperçu est obligatoire. Manques connus : « devra se passer de X », « X touché, sera évalué »,
  « le Lensois X » (forme refusée, y compris pour un joueur du club émetteur).
- Erreur connue : « le défenseur lensois X est suspendu » est attribué au club émetteur.
- Un adversaire n'est reconnu que par ses noms en base. « PSG » et « Paris Saint-Germain » n'y sont pas
  (`paris sg`, `paris saint germain fc`) : ni rattachement, ni refus d'un joueur de ce club.
- `OWN_NOTE` est une déclaration : l'outil ne détecte pas un article recopié dans une note.
- L'isolation est prouvée par les imports et par la comparaison des sorties. Une lecture SQL sans effet
  sur les sorties passerait inaperçue.
- Les coupes nationales ne sont pas en base : « prochain match » veut dire prochain match connu.
- Une liste d'absents sur plusieurs lignes n'est pas lue.
- Les jours cités sont interprétés en UTC.
