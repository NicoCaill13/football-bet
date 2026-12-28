# Architecture et modèle mathématique d’un moteur de pronostics sportifs pré-match

**Version 1.0 — Spécification technique et mathématique · TypeScript · Football européen**

Cette première version couvre les huit compétitions et l’ensemble des règles ci-dessous. Les trois étapes du § 12 décrivent l’ordre d’implémentation au sein de cette même version.

**Pré-match exclusivement.** La fenêtre de publication ferme par défaut cinq minutes avant le coup d’envoi. Ensuite, la prédiction reste une archive : aucune recommandation active, aucun suivi du match, aucun calcul en direct. Le résultat officiel est importé ultérieurement pour évaluation.

> **Note de périmètre (28 décembre 2026).** Ce document décrit la cible de la V1.0, pas l'état livré.
>
> | Statut | Éléments |
> |---|---|
> | Publié | Poisson (`L1`, `LL`, `PL`, `SA`, `BUN`), modèle `UCL` pour les matchs entre clubs de ces cinq championnats |
> | Publié en observation | `CONSENSUS_INDEPENDENT` (cinq championnats). Poisson reste la référence, y compris en `L1` et `PL` |
> | Livré, commande de lecture | `engine:evaluate-published` : prédictions publiées comparées aux résultats |
> | Livré, non publié | Dixon-Coles et Elo seuls, double temporalité, consensus avec marché, retrait de marge, bootstrap, simulation de paris |
> | Livré, sans effet | Actualités par dépôt manuel et règles |
> | Non livré | `UEL`, `UECL`, xG, RSS, LLM, repos et congestion |
>
> Le moteur s'utilise en ligne de commande. NestJS et Zod, cités au § 1, ne sont pas utilisés.
>
> Détail : [`stage-2-report.md`](reports/stage-2-report.md) et [`stage-3-report.md`](reports/stage-3-report.md).

## Périmètre fonctionnel

* Championnats : Ligue 1 (`L1`), Premier League (`PL`), Serie A (`SA`), Bundesliga (`BUN`) et La Liga (`LL`).
* Compétitions UEFA : Champions League (`UCL`), Europa League (`UEL`) et Conference League (`UECL`), à partir de la phase de ligue dans le format actuel.
* Contexte uniquement : tours qualificatifs, coupes nationales et championnats des autres clubs européens. Leurs calendriers et résultats terminés renseignent la force des adversaires, les déplacements et la récupération.
* Marchés : 1N2, Over/Under 2,5 et les deux équipes marquent (BTTS), sur 90 minutes, temps additionnel inclus. Ni prolongations, ni tirs au but, ni qualification.

---

## 0. Philosophie et démarche intellectuelle (« Pourquoi cette approche ? »)

Demander directement à un LLM *« Qui va gagner ce match ? »* à partir d’articles de presse présente trois risques :
1. **Biais narratif et récence** : la presse sportive sur-réagit aux derniers résultats, aux séries psychologiques ou à la réputation des clubs.
2. **Mauvaise calibration** : un LLM ne sait pas naturellement distinguer une probabilité réelle de `52 %` d'une probabilité de `65 %`. Or, dans les paris sportifs, cette différence sépare un modèle rentable d'un modèle perdant.
3. **Marge du bookmaker** : sans comparer la probabilité estimée au marché réel (débarrassé de la marge du bookmaker), un bon taux de réussite apparent peut quand même générer des pertes à long terme.

**La règle d'or** : séparer strictement :
* **Le quantitatif** (un moteur probabiliste mathématique pur qui établit la *baseline*).
* **Le qualitatif** (les informations sportives extraites par le LLM sous forme de **signaux factuels typés**, jamais sous forme de pronostic).
* **La décision** (un filtre mathématique d'espérance de gain $EV$ face aux cotes réelles).

---

## 1. Architecture modulaire full TypeScript

Monolithe modulaire hexagonal : Node.js LTS, TypeScript strict, NestJS, PostgreSQL, Prisma, Zod et Docker Compose. Les adaptateurs isolent les fournisseurs, la persistance et l’horloge. Le moteur numérique TypeScript est pur et déterministe : données, instant de décision, version du modèle et configuration sont des entrées explicites. Production et backtest utilisent les mêmes calculs et règles.

1. **Ingestion** : normaliser les identifiants, valider les contrats et archiver chaque version des données pré-match.
2. **Variables** : calculer les forces, la forme, le contexte du calendrier et la couverture disponible à l’instant de décision.
3. **Prédiction** : comparer Poisson, Dixon-Coles, xG, Elo et marché, puis évaluer un consensus calibré.
4. **Actualités** : extraire les faits et leur provenance, en observation par défaut.
5. **Décision et restitution** : estimer l’incertitude, expliquer chaque sélection ou rejet et appliquer le verrou temporel (§ 10). La cote décimale réellement proposée $C$ détermine l’espérance estimée par unité :
   $$EV = (P_{\text{modèle}} \times C) - 1 > 0$$
6. **Évaluation** : rapprocher les prédictions figées des résultats définitifs, puis comparer les versions hors échantillon.

Exécuter entraînements et backtests dans un processus CLI distinct du serveur HTTP NestJS. Pour les réajustements indépendants du bootstrap, utiliser un pool borné de Worker Threads. Dériver la graine de chaque tirage de son indice et de la graine globale, puis agréger par indice pour rendre le résultat indépendant de l’ordonnancement.

---

## 2. Sources et disponibilité des données

Sources candidates : vérifier les droits d’usage, les quotas et la couverture par saison, compétition et marché avant intégration. Ne pas supposer que les données du Big Five existent pour toutes les rencontres UEFA.

* `football-data.org` et `API-Football` : calendriers, résultats définitifs et, selon disponibilité, compositions et absences pré-match.
* `Understat` : xG, xA et npxG de rencontres terminées, via un adaptateur TypeScript si l’accès est autorisé.
* `football-data.co.uk` : archives de résultats et de cotes. Distinguer prix observés à la décision et références de clôture.
* `OddsPapi` ou `The Odds API` : marchés pré-match uniquement, avec horodatage, opérateur et ligne exacte.
* Flux RSS, conférences et communiqués officiels : conserver la source primaire et distinguer les reprises.

Enregistrer en UTC `event_at`, `published_at`, `collected_at` et, pour un résultat définitif, `result_available_at`. Conserver chaque correction comme une nouvelle observation. L’heure du coup d’envoi n’est jamais une preuve de disponibilité du score.

Pour chaque donnée, conserver la qualité de son horodatage et appliquer les règles suivantes à l’instant de décision $T$ :

* `OBSERVED` : en production et en évaluation prospective, exiger `collected_at <= T`. Une publication plus ancienne ne permet pas d’antidater l’ingestion. Pour un résultat, exiger aussi `result_available_at <= T` ; sans heure officielle plus précise, retenir la première collecte du résultat définitif. Un calendrier futur déjà collecté reste admissible.
* `PUBLISHED` : uniquement pour reconstruire une archive sans collecte contemporaine, utiliser l’heure fiable de publication de la version concernée, jamais la date d’import du fichier. Pour un score, il faut la publication du résultat définitif.
* `ESTIMATED` : à défaut, une simulation historique séparée peut approximer la disponibilité du résultat à `kickoff + 150 min` pour un match ordinaire achevé à 90 minutes. Exclure les interruptions, reports, prolongations et horaires douteux. Signaler la part estimée et comparer au scénario sans ces observations. Cette approximation ne vaut ni pour les cotes ni pour les xG.

Exemple : à 15 h 55, le score final d’un match commencé à 15 h ne peut pas mettre à jour Elo, les forces ou les variables du match de 16 h. Appliquer le même filtre avant chaque réentraînement et chaque calcul de variable.

Pour les xG, conserver `providerId`, `metricVersion`, `sourceDatasetVersion` et `collectedAt`. Signaler les versions inconnues et contrôler les ruptures de méthode avant de regrouper deux séries.

### 2.1. Identités et éligibilité

Les identifiants internes sont stables. `provider_entity_mappings` associe fournisseur, type, identifiant externe et période de validité à une identité interne. `team_aliases`, `player_aliases`, `competition_aliases` et `venue_aliases` servent à proposer des rapprochements par nom. Toute ambiguïté rejoint `identity_resolution_queue` ; interdire les jointures approximatives silencieuses. Si l’identité est indispensable à la prédiction, retourner `SKIP` jusqu’à résolution.

Le statut officiel `FINISHED` ne suffit pas. Historiser le motif et quatre indicateurs indépendants : `eligibleForRating` (Elo), `eligibleForGoalModel`, `eligibleForXgModel` et `eligibleForEvaluation`. Exclure par défaut les forfaits administratifs, annulations et rencontres interrompues non achevées des quatre usages. Un 3-0 sur tapis vert n’est pas une performance sportive. Un match rejoué reçoit une identité distincte liée à l’original. Des xG manquants n’invalident pas à eux seuls un score sportif définitif.

---

## 3. Schéma JSON minimal pour la couche « Infos sportives »

Le LLM alimente un registre persistant d’événements. Exemple de sortie, validée par Zod et rapprochée du texte source :

```json
{
  "team_id": "team_123",
  "player_id": "player_456",
  "category": "injury",
  "status": "confirmed_out",
  "source_type": "official_press_conference",
  "published_at": "2026-12-18T12:30:00Z",
  "source_url": "https://example.com/article",
  "evidence": "The player will not be available on Sunday."
}
```

L’ingestion rattache le fait à la rencontre concernée, déduplique les reprises et historise les confirmations, contradictions, retours et expirations. Une information ancienne peut rester pertinente, mais un forfait pour dimanche ne vaut pas pour tous les matchs suivants. Le LLM ne fixe ni probabilité, ni poids, ni décision. En observation, ses sorties ne modifient ni les prédictions ni les exclusions.

---

### 3.1. Protection contre les fuites historiques

* `HISTORICAL_BACKTEST` : forcer `news.weight = 0` et exclure les sorties du LLM des filtres et du tri. Un modèle récent peut connaître le résultat même si l’article fourni est antérieur au match.
* `PROSPECTIVE_EVALUATION` : évaluer séparément les variantes sur des extractions produites, versionnées et figées avant `lockAt`. Ne jamais régénérer ces extractions après la rencontre.
* `PRE_MATCH_PREDICTION` : observation seule par défaut. Une activation exige une validation prospective indépendante et une nouvelle version explicite de la configuration.

## 4. Le modèle mathématique : Poisson et Dixon-Coles

### Pourquoi travailler en espace logarithmique ?
Pour combiner les forces statistiques et les ajustements issus des actualités sans jamais obtenir de taux de buts négatifs, on modélise $\ln(\lambda_H)$ et $\ln(\lambda_A)$. Les effets deviennent ainsi additifs en log-espace (et multiplicatifs en taux de buts), ce qui permet de les borner et de les calibrer indépendamment.

### 4.1. Socle de Poisson indépendant

Pour un match opposant l'équipe à domicile $H$ (buts marqués $X$) à l'équipe à l'extérieur $A$ (buts marqués $Y$) :

$$P_{\text{P}}(X = x, \, Y = y) = \frac{\lambda_H^x \, e^{-\lambda_H}}{x!} \cdot \frac{\lambda_A^y \, e^{-\lambda_A}}{y!}$$

Paramétrisation log-linéaire :

$$\ln(\lambda_H) = \mu_L + \gamma_L + \alpha_H + \beta_A$$

$$\ln(\lambda_A) = \mu_L + \alpha_A + \beta_H$$

* $\mu_L$ : logarithme du taux de buts extérieur de référence du championnat $L$ pour des forces centrées.
* $\gamma_L$ : avantage du terrain dans le championnat $L$ (multiplicateur $e^{\gamma_L}$).
* $\alpha_i$ : **force offensive** de l'équipe $i$ (plus $\alpha_i$ est élevé, plus elle marque).
* $\beta_j$ : **faiblesse défensive** de l'équipe $j$ (plus $\beta_j$ est élevé, plus elle **encaisse** de buts).

Contraintes d'identifiabilité sur les $N$ équipes du championnat :

$$\sum_{i=1}^{N} \alpha_i = 0 \qquad \text{et} \qquad \sum_{i=1}^{N} \beta_i = 0$$

### Extraction des marchés depuis la matrice des scores

Calculer les probabilités par récurrence : $p_0=e^{-\lambda}$, puis $p_{k+1}=p_k\lambda/(k+1)$. Choisir $K\geq 2$ pour que la masse résiduelle de chaque marginale soit inférieure à $10^{-10}$. Appliquer la correction éventuelle, contrôler la masse perdue puis renormaliser la matrice $M_{x,y}$ :
* **1 / N / 2** : sommes respectivement sur $x > y$, $x = y$, et $x < y$.
* **Over 2.5** : somme sur $x + y \ge 3$.
* **BTTS Oui** (*Les deux équipes marquent*) : somme sur $x \ge 1$ et $y \ge 1$.
* **Cote juste (*no-vig*)** : $C_{\text{fair}} = 1 / P(\text{issue})$.

### 4.2. La correction de Dixon-Coles (1997)

Si les fréquences des petits scores s’écartent du Poisson indépendant, Dixon et Coles permettent d’estimer une correction $\rho$ via un facteur $\tau_{\lambda_H, \lambda_A}(x, y)$ appliqué **uniquement aux 4 scores faibles** :

$$P_{\text{DC}}(X = x, \, Y = y) = \tau_{\lambda_H, \lambda_A}(x, y) \cdot P_{\text{P}}(X = x, \, Y = y)$$

$$\tau_{\lambda_H, \lambda_A}(x, y) = \begin{cases} 1 - \lambda_H \lambda_A \rho & \text{si } (x, y) = (0, 0) \\ 1 + \lambda_H \rho & \text{si } (x, y) = (0, 1) \\ 1 + \lambda_A \rho & \text{si } (x, y) = (1, 0) \\ 1 - \rho & \text{si } (x, y) = (1, 1) \\ 1 & \text{sinon} \end{cases}$$

*(Le croisement de $\lambda_H$ sur `(0,1)` et $\lambda_A$ sur `(1,0)` garantit que les espérances marginales $\mathbb{E}[X] = \lambda_H$, $\mathbb{E}[Y] = \lambda_A$ et la somme totale restent rigoureusement inchangées.)*

Contrainte de non-négativité de $\tau$ à respecter pendant l'optimisation :

$$\max\!\left(-\frac{1}{\lambda_H}, \, -\frac{1}{\lambda_A}\right) \le \rho \le \min\!\left(\frac{1}{\lambda_H \lambda_A}, \, 1\right)$$

Noter $a_m,b_m$ les bornes ci-dessus. Pour un $\rho$ commun, optimiser sur $[\max_m a_m+\varepsilon,\min_m b_m-\varepsilon]$ pour **tous** les matchs d’entraînement de poids positif, avec $\varepsilon=10^{-6}$. En estimation conjointe, recalculer les bornes quand les taux changent. Exiger des taux finis strictement positifs et un intervalle non vide ; sinon signaler l’échec numérique.

En prédiction, recalculer les bornes sur les taux définitifs du match, après tout ajustement. Avant d’évaluer $\tau$, projeter $\hat\rho$ sur cet intervalle intérieur : $\rho_{eff}=\min(b-\varepsilon,\max(a+\varepsilon,\hat\rho))$. Journaliser `estimatedRho`, `effectiveRho` et `rhoWasClamped`. Mesurer la fréquence de projection par compétition. Ne jamais écrêter les cellules individuellement : cela modifierait la masse et les marginales.

### 4.3. Décroissance temporelle et régularisation

À la date $T$, poser $w_m=e^{-\xi(T-t_m)}$ et $S=\sum_m w_m$. Si $S=0$, l’ajustement est impossible. Pour l’estimation conjointe de référence, la perte négative par match, à constantes près, est :

$$\ell_m=\lambda_{H,m}-x_m\ln\lambda_{H,m}+\lambda_{A,m}-y_m\ln\lambda_{A,m}-\ln\tau_{\lambda_{H,m},\lambda_{A,m}}(x_m,y_m).$$

Minimiser la perte moyenne pondérée avec une pénalité centrée sur l’a priori $b_0$ des paramètres de force $b$ :

$$J=\frac{1}{S}\sum_m w_m\ell_m+\nu(b-b_0)^\top R(b-b_0).$$

La matrice $R$ est symétrique positive semi-définie. Par championnat, représenter séparément l’attaque et la défense par $\alpha=Qz_\alpha$ et $\beta=Qz_\beta$, avec $Q^\top Q=I$ et $\mathbf{1}^\top Q=0$ (base de Helmert orthonormale). Centrer les a priori dans le même espace puis les projeter par $Q^\top$. Une pénalité isotrope conserve ainsi sa norme. Pour des poids par club, transformer aussi la matrice complète par $Q^\top R_{\text{clubs}}Q$ ; ne pas supposer qu’elle reste diagonale. Appliquer une contrainte de centrage distincte aux forces des championnats.

Calibrer $\nu$ par horizon sur validation chronologique. Pour chaque club et horizon, publier $N_{\mathrm{eff}}=(\sum_m w_m)^2/\sum_m w_m^2$ sur ses matchs admissibles de poids positif. Cet indicateur mesure la concentration des poids, pas le nombre d’observations indépendantes.

* $\xi \approx 0{,}0019/\text{jour}$ correspond à une demi-vie d'un an ($e^{-0{,}0019 \times 365} \approx 0{,}50$).
* $\xi \approx 0{,}0038/\text{jour}$ correspond à une demi-vie de 6 mois.

Tester une double temporalité : pour chaque force $f$ offensive ou défensive, $f=(1-\eta)f_{long}+\eta f_{court}$. Comparer une demi-vie longue de 365 jours et une courte de 45 à 90 jours à la baseline simple. Ajuster $\eta$, les demi-vies et la régularisation sur validation chronologique. À l’intersaison, tester un rapprochement vers la moyenne tenant compte du renouvellement de l’effectif.

### 4.4. Rencontres européennes

Sur une échelle commune, pour la compétition $C$ et l’écart $d=S_{L_H}-S_{L_A}$ entre forces des championnats :

$$\ln\lambda_H=\mu_C+\gamma_C+\alpha_H+\beta_A+d/2,\qquad
\ln\lambda_A=\mu_C+\alpha_A+\beta_H-d/2.$$

Pour chaque championnat $L$ et période d’affiliation modélisée, imposer $\sum_{i\in L}\alpha_i=\sum_{i\in L}\beta_i=0$ et, entre championnats, $\sum_L S_L=0$. Rattacher chaque équipe à sa division **à la date du match**, jamais à sa division actuelle. En cas de changement de division, distinguer les paramètres par affiliation et adapter le centre de la pénalité (§ 5).

En championnat national, $\mu_C=\mu_L$ et $\gamma_C=\gamma_L$ hors neutralisation du terrain. Les coupes nationales renseignent uniquement le calendrier, la fatigue et les déplacements : leurs résultats ne mettent à jour ni Elo, ni les forces de buts, ni la calibration xG.

Relier deux championnats si une confrontation admissible de poids positif les oppose dans l’entraînement. Vérifier la connectivité du graphe et le rang du modèle contraint. Entre composantes déconnectées, ne pas interpréter un écart produit par la seule régularisation : utiliser une référence indépendante validée ou `SKIP`. Régulariser les écarts peu documentés.

Sur terrain neutre, fixer l’avantage effectif $\gamma_C=0$ pour ce match. Le terme $d$ s’annule dans un même championnat. Tester hors échantillon l’hypothèse symétrique $+d/2,-d/2$ contre des effets offensifs et défensifs distincts et centrés. Ne pas ajouter cet écart à des forces déjà ajustées au niveau européen. Comparer à un Elo européen mis à jour uniquement sur résultats admissibles.

Versionner par saison le format, les phases et la règle historique des buts à l’extérieur. Avant un retour, utiliser le score officiel de l’aller, exprimé du point de vue des équipes du retour. Distinguer match unique, aller, retour et terrain neutre. Le cumul contextualise le match, il ne s’ajoute pas aux buts prédits.

Calculer les heures de repos, matchs sur 7 et 14 jours, déplacements, prolongations passées et délai avant le prochain match connu. Les effets de rotation sont à tester, pas à présumer. Mutualiser les paramètres des phases peu représentées ; si la couverture ne permet aucun modèle validé, retourner `SKIP`.

---

## 5. Intégrer les xG proprement (sans casser Dixon-Coles)

Les xG réduisent fortement la variance liée à la finition et à la chance. **Cependant**, on ne peut pas remplacer les buts entiers par des xG réels à l'intérieur du terme $\tau$ de Dixon-Coles, car $\tau$ modélise une corrélation discrète liée au tableau d'affichage.

### Méthode robuste en 2 étapes
1. **Étape A — Forces $(\mu_L, \gamma_L, \alpha, \beta)$ sur cible hybride** : on optimise la quasi-log-vraisemblance de Poisson sur un mélange pondéré (valide mathématiquement car $y^* \ln \lambda - \lambda$ conserve la bonne dérivée pour tout réel $y^* \ge 0$) :
   $$y^*_{H,m} = w \cdot \text{xG}_{\text{adj}, H, m} + (1 - w) \cdot g_{H,m}$$
   avec $w \in [0,1]$ calibré sur le Log-Loss des vrais scores en validation chronologique, en conservant $w=0$ comme référence.
2. **Étape B — Paramètre $\rho$ sur les vrais scores entiers** : une fois $\lambda_{H,m}$ et $\lambda_{A,m}$ figés, on estime l'unique scalaire $\rho$ par maximum de vraisemblance sur les vrais scores $(g_{H,m}, g_{A,m})$ :
   $$\hat{\rho} = \arg\max_{\rho} \sum_{m=1}^{M} e^{-\xi (T - t_m)} \ln \tau_{\lambda_{H,m}, \lambda_{A,m}}(g_{H,m}, g_{A,m})$$

### Solveur numérique TypeScript

La procédure en deux étapes est distincte de l’optimisation conjointe du § 4.3. Pour l’étape A, reprendre les poids temporels et la pénalité, **sans** le terme $\ln\tau$. Avec $w=0$, utiliser directement les buts, sans exiger de xG.

* **A — L-BFGS** : dans les coordonnées centrées du § 4.3, empiler deux lignes par match (domicile et extérieur) dans $X$. Répéter $w_m$ sur les deux entrées de la diagonale de $W$, mais compter chaque match une fois dans $S$. Le gradient est $X^\top W(\exp(Xb)-y^*)/S+2\nu R(b-b_0)$. La stricte convexité exige qu’aucune direction non nulle ne soit à la fois invisible aux observations pondérées et non pénalisée. Vérifier le rang, comparer le gradient aux différences finies et contrôler la convergence. Repartir du dernier ajustement disponible accélère le calcul mais ne remplace pas un a priori.
* **B — Brent borné** : à taux fixes, maximiser la somme pondérée des logarithmes de facteurs affines positifs sur l’intervalle du § 4.2. Elle est strictement concave si au moins un petit score informatif a un poids positif. Sinon, retenir $\rho=0$ et signaler la non-identifiabilité. Comparer aussi les bornes et tracer les optima de bord.
* Versionner les tolérances, limites d’itérations et diagnostics. Une non-convergence ou une valeur non finie invalide l’ajustement ; ne pas publier silencieusement le dernier itéré.

### Trois verrous empiriques indispensables
* **Recalibrage d’échelle** : avant l’étape A, pour chaque championnat, fournisseur et méthode xG compatible, estimer $\kappa_L=\sum_m w_m(g_{H,m}+g_{A,m})/\sum_m w_m(xG_{H,m}+xG_{A,m})$ sur les seuls matchs d’entraînement disposant des deux mesures, à périmètre identique. Appliquer $xG_{\mathrm{adj}}=\kappa_L xG$ aux deux équipes. Exiger un dénominateur positif et une couverture minimale fixée avant validation ; sinon revenir à une variante validée sans recalibrage ou sans xG. Comparer à $\kappa_L=1$ et contrôler hors échantillon l’écart entre total prédit et total observé.
* **Cartons rouges et penaltys** : réduire le poids des matchs avec carton rouge avant la 60e minute (ex. poids `0,5`) et privilégier les `npxG` + une part fixe de penaltys.
* **A priori des promus** : estimer les centres offensif et défensif à partir des promotions antérieures connues dans la division d’accueil. Les intégrer à $b_0$ après centrage, sans imposer de signe arbitraire. Procéder de même pour les relégations ; sans historique comparable, retenir un centre neutre. Valider l’effet sur les équipes à faible $N_{\mathrm{eff}}$.

Sur les seules archives de rencontres terminées, tester un ajustement des xG selon le score au moment du tir et l’équilibre numérique. Estimer les coefficients sur l’entraînement et comparer aux xG bruts. Cela ne nécessite aucun suivi en cours de match.

---

## 6. Expérimentation hors production : effet des actualités sur $\lambda$

Le code déterministe traduit le JSON du LLM en deux décalages logarithmiques distincts par équipe : $\Delta^{\text{att}}$ (force offensive) et $\Delta^{\text{def}}$ (faiblesse défensive, donc **positif** lorsqu'un défenseur majeur manque).

$$\ln(\lambda_H^{\text{adj}}) = \ln(\lambda_H^{\text{base}}) + \theta_{\text{news}} \cdot \left(\Delta_H^{\text{att}} + \Delta_A^{\text{def}}\right)$$

$$\ln(\lambda_A^{\text{adj}}) = \ln(\lambda_A^{\text{base}}) + \theta_{\text{news}} \cdot \left(\Delta_A^{\text{att}} + \Delta_H^{\text{def}}\right)$$

Sur terrain neutre, appliquer uniquement la règle du § 4.4, sans seconde correction. À huis clos sur terrain non neutre, tester un ajustement de l’avantage domicile séparément.

### 6.1. Formule d'un signal élémentaire $\delta_k$

$$\delta_k = \text{signe}_k \cdot w_{\text{cat}(k)} \cdot p_{\text{statut}(k)} \cdot r_{\text{joueur}(k)} \cdot s_k \cdot c_k$$

* $w_{\text{cat}}$ : impact maximal par catégorie en unité log-$\lambda$.
* $p_{\text{statut}}$ : probabilité effective (`out` = `1,0`, `doubtful` = `0,4–0,6`, `likely_return` = `0,7`).
* $r_{\text{joueur}}$ : **impact marginal par rapport au remplaçant direct** (part des minutes + part des `npxG + xA`).
* $s_k$ : facteur de nouveauté défini ci-dessous pour une absence en cours.
* $c_k$ : confiance de la source (conférence officielle = `0,95`, média fiable = `0,75–0,85`, rumeur = `0,0`).

À la date de décision $T$, $\mathcal H_i$ comprend tous les matchs admissibles du club depuis l’intégration du joueur à l’effectif actuel, apparitions et absences incluses. $\mathcal A_i$ contient uniquement les matchs de la série d’indisponibilité confirmée en cours. Une non-sélection tactique n’est pas une indisponibilité. Mesurer l’exposition par la part pondérée des minutes effectivement jouées dans cet historique. Sans apparition ou sans données de minutes fiables, ne pas appliquer le signal. Pour une recrue peu utilisée, moduler $r_{\text{joueur}}$ par cette exposition une seule fois : $s_k=1$ ne prouve pas que le joueur a contribué aux forces estimées.

$$W_i(\xi)=\sum_{m\in\mathcal H_i}e^{-\xi(T-t_m)},\quad
W_{i,abs}(\xi)=\sum_{m\in\mathcal A_i}e^{-\xi(T-t_m)},\quad
s_k(\xi)=1-\frac{W_{i,abs}(\xi)}{W_i(\xi)}.$$

Si $W_i=0$, marquer le signal non estimable et ne pas l’appliquer. Sinon, en double temporalité, reprendre exactement les paramètres du moteur : $s_k=(1-\eta)s_k(\xi_{long})+\eta s_k(\xi_{court})$. Cette approximation reste à valider prospectivement.

**Retour d'un joueur (`likely_return`).** Le modèle a déjà appris l'équipe sans lui : c'est la part des matchs récents joués en son absence qui est nouvelle. La nouveauté d'un retour vaut donc $1-s_k=W_{i,abs}/W_i$, avec la série d'absence qui s'achève. Elle est faible après une absence courte et proche de `1` après une absence qui couvre presque tout l'historique pondéré.

### 6.2. Plages indicatives de $w_{\text{cat}}$

Hypothèses expérimentales uniquement. Dans la formule précédente, utiliser la valeur absolue du poids et appliquer le signe une seule fois.

| Catégorie | Cible | Plage indicative $w_{\text{cat}}$ (log-$\lambda$) | Traitement recommandé |
| :--- | :--- | :--- | :--- |
| **Buteur / créateur clé absent** | $\Delta^{\text{att}}$ | `-0,08` à `-0,14` | Appliquer selon $r_{\text{joueur}}$ et $s_k$ |
| **Gardien #1 / défenseur central majeur** | $\Delta^{\text{def}}$ | `+0,05` à `+0,10` | Augmente le $\lambda$ de l'adversaire |
| **Rotation européenne (match < 72h)** | $\Delta^{\text{att}}$ & $\Delta^{\text{def}}$ | `-0,06` (att) / `+0,05` (def) | Surtout après déplacement long |
| **Huis clos hors terrain neutre** | $\Delta_\gamma$ | `-0,05` à `-0,10` | Réduit l'avantage domicile |
| **Nouvel entraîneur (1er–2e match)** | `skip_bet` | `0` par défaut | Déclencher `SKIP` (variance extrême) |

### 6.3. Plafonnement doux (saturation $\tanh$)

Pour chaque dimension, poser $u=\sum_k\delta_k$ et choisir une amplitude positive $B$ selon le signe de $u$. Une faiblesse défensive accrue a le signe opposé à une baisse de force offensive :

* Attaque : $B=0{,}18$ si $u<0$, sinon $0{,}10$ ; limites $-0{,}18$ et $+0{,}10$.
* Faiblesse défensive : $B=0{,}18$ si $u>0$, sinon $0{,}10$ ; limites $-0{,}10$ et $+0{,}18$.

$$\Delta_i^{\text{unit}}=B\tanh(u/B).$$

### 6.4. Garde-fou scientifique : le paramètre $\theta_{\text{news}}$

En production, $\theta_{\text{news}}=0$ par défaut. Estimer une variante dans $[0,1]$ sur validation chronologique, puis comparer à zéro sur une période indépendante. Mesurer le nombre de cas réellement affectés, la calibration, le Log-Loss et l’incertitude du gain. Ni un seuil de 300 matchs ni une CLV positive ne suffisent à valider l’activation.

---

## 7. Exemple numérique complet (match d'illustration)

Paramètres du championnat : $\mu_L = 0{,}10$, $\gamma_L = 0{,}22$.  
Forces issues des xG : $\alpha_H = +0{,}10$, $\beta_H = -0{,}05$ ; $\alpha_A = +0{,}02$, $\beta_A = +0{,}06$.

**1. Calcul du $\lambda$ de base**
* $\ln(\lambda_H^{\text{base}}) = 0{,}10 + 0{,}22 + 0{,}10 + 0{,}06 = 0{,}48 \implies \lambda_H^{\text{base}} = e^{0{,}48} \approx 1{,}62$
* $\ln(\lambda_A^{\text{base}}) = 0{,}10 + 0{,}02 - 0{,}05 = 0{,}07 \implies \lambda_A^{\text{base}} = e^{0{,}07} \approx 1{,}07$

**2. Simulation de trois signaux** ($\theta_{\text{news}}=1$ uniquement pour illustrer le calcul ; en observation, les taux de base restent inchangés) :
* *Domicile, buteur titulaire forfait pour la 1re fois* : $\delta_1 = -0{,}12 \times 1{,}0 \times 0{,}90 \times 1{,}0 \times 0{,}95 = -0{,}1026$
* *Domicile, défenseur central absent* (part pondérée de la série d’absence supposée égale à 80 %, donc $s=0{,}20$) : $\delta_2 = +0{,}08 \times 1{,}0 \times 0{,}70 \times 0{,}20 \times 0{,}90 = +0{,}0101$
* *Extérieur, rotation légère post-coupe d'Europe* : $\delta_3 = -0{,}06 \times 0{,}60 \times 0{,}80 \times 1{,}0 \times 0{,}85 = -0{,}0245$

Après saturation séparée des trois dégradations ($B=0{,}18$ dans chaque cas) :
* $\lambda_H^{\text{adj}} \approx 1{,}47$ (`-8,9 %`)
* $\lambda_A^{\text{adj}} \approx 1{,}06$ (`-1,4 %`)

**3. Impact de Dixon-Coles ($\rho = -0{,}10$) sur les 4 petits scores**

| Score | Facteur $\tau$ | Poisson pur ($\rho = 0$) | Dixon-Coles ($\rho = -0{,}10$) | Écart |
| :--- | :--- | :--- | :--- | :--- |
| **`0-0`** | `1,156` | `7,97 %` | **`9,21 %`** | `+1,24 pt` |
| **`1-0`** | `0,894` | `11,73 %` | **`10,49 %`** | `-1,24 pt` |
| **`0-1`** | `0,853` | `8,42 %` | **`7,18 %`** | `-1,24 pt` |
| **`1-1`** | `1,100` | `12,40 %` | **`13,64 %`** | `+1,24 pt` |

On observe que Dixon-Coles transfère symétriquement `1,24` point des victoires étriquées vers les nuls (`+2,48` pts sur le nul, `+1,24` pt sur BTTS Oui) tout en laissant l'Over/Under 2.5 rigoureusement inchangé.

---

## 8. Réalité statistique, variance et vérité sur les combinés

### 8.1. Taux de réussite et rendement

Mesurer les résultats par compétition, marché et horizon. Aucun taux de réussite ou rendement cible n’est présumé.
* **La loi d'or** : le taux de réussite ne veut rien dire sans la cote. Le seuil de rentabilité est $P_{\text{seuil}} = 1 / C$ (à `1,50`, `65 %` de réussite fait perdre de l'argent ; à `2,50`, `42 %` suffit pour gagner).
* **Variance** : à mises égales, cote `2,00`, probabilité de succès de 50 % et paris indépendants, l’écart-type du ROI vaut $1/\sqrt{n}$, soit 10 points sur 100 paris et 3,2 points sur 1 000.

### 8.2. Pourquoi les combinés forcés (Ven/Sam/Dim) détruisent le capital
* **Sans avantage (`TRJ 92 %`)**, la marge se multiplie : un combiné de 3 matchs donne $0{,}92^3 - 1 =$ **`-22,1 %`** d'EV (vs `-8 %` en simple).
* Ce calcul suppose des événements indépendants et le même rendement attendu pour chaque sélection. Aucun multiplicateur universel de croissance ne se déduit de ces seuls chiffres.
* **Forcer un ticket le vendredi** (très peu de matchs) oblige le script à piocher des matchs sans *value*. L'option `NO_BET` / `SKIP` est obligatoire.

---

## 9. Marché, consensus et incertitude

1. **Référence de marché** : pour chaque marché complet et frais d’un même opérateur, utiliser $q_i=(1/C_i)/\sum_j(1/C_j)$. Comparer aux méthodes additive, Power et Shin ; rejeter les distributions invalides. Agréger les références comparables sans assimiler les opérateurs à des sources indépendantes. La cote offerte, elle, reste brute pour le calcul d’EV.
2. **Elo** : calculer $E_H=1/(1+10^{(R_A-R_H-HFA)/400})$ et mettre à jour $R'_H=R_H+K(S_H-E_H)$ avec $S_H$ égal à 1, 0,5 ou 0. Appliquer la variation opposée à l’adversaire. L’espérance Elo ne donne pas le nul : calibrer une distribution 1N2 distincte.
3. **Consensus** : par marché, combiner seulement les modèles fournissant une distribution valide sur les mêmes issues : $P=\sum_i w_iP_i$, $w_i\geq0$, $\sum_i w_i=1$. Apprendre les poids sur des prédictions chronologiques hors entraînement. Comparer aux références marché seul et modèle sans marché.
4. **Incertitude** : rééchantillonner des blocs temporels de l’entraînement et réestimer le modèle. Utiliser un quantile bas prédéfini des probabilités obtenues, $P_{bas}$, pour tester $EV_{prudente}=C P_{bas}-1$. Cette estimation ne garantit pas le rendement. Suivre séparément désaccord des modèles et données manquantes.

---

Pour Shin en 1N2, résoudre numériquement l’équation de normalisation par dichotomie ou Brent avec racine encadrée. Vérifier la convergence, la positivité et la somme des probabilités ; écarter la variante en cas d’échec.

### 9.1. Calibration après mélange

Archiver `independentProbability` sans marché et `consensusProbability` avec marché. Un poids élevé du marché rapproche mécaniquement le consensus de la référence. Calibrer les seuils **après** mélange, par marché et ensemble de modèles disponibles, sur validation uniquement. Elo 1N2 ne participe ni au BTTS ni à l’Over/Under. En cas de modèle manquant, utiliser une variante validée pour ce périmètre ou `SKIP`. Mesurer la couverture sans imposer de quota.

### 9.2. Bootstrap temporel

Tirer avec remise des semaines calendaires UTC entières de l’entraînement, ensemble pour les compétitions concernées. Conserver $T$, les dates originales et les poids $e^{-\xi(T-t_m)}$ ; la multiplicité du bloc multiplie le poids, sans redater ni réordonner les rencontres. Recalculer $S$ avec ces multiplicités. Réestimer les paramètres sportifs, mais figer pour chaque tirage la probabilité du marché, les poids du consensus, les hyperparamètres et la calibration de sortie. Cette dispersion est conditionnelle à ces choix.

Un tirage échoue si un modèle requis ne converge pas ou fournit une distribution invalide. Ne pas modifier le mélange pour sauver ce tirage. Sur 300 tirages, tolérer au plus 5 % d’échecs : en dessous de 285 succès, `P_bas = null` et `SKIP` pour le filtre prudent. Avec $B_v$ succès, trier les probabilités valides et prendre le rang $\lceil qB_v\rceil$ à partir de 1. À $q=0{,}1$, prendre la 29e valeur sur 285 ou la 30e sur 300. Fixer ces paramètres avant le test, tracer les causes et la concentration des échecs et vérifier la stabilité en validation. Ce quantile ne garantit pas une probabilité réelle minimale.

## 10. Workflow opérationnel pré-match et verrouillage

### 10.1. Cycle de vie par rencontre

* `SCHEDULED` : rencontre programmée. Horaire ou statut incertain : `SKIP`.
* `PRE_MATCH` : calculs autorisés tant que la fenêtre est ouverte. Chaque publication est versionnée.
* `LOCKED` : dernière prédiction figée, ou absence de prédiction si aucun calcul n’a abouti. Les recommandations expirent, y compris dans les caches et rapports.
* `FINISHED` : import différé du résultat officiel à 90 minutes, sans interrogation pendant la rencontre.
* `EVALUATED` : évaluation séparée de la prédiction immuable et alimentation des entraînements futurs.

**Règle de fermeture.** En UTC, `lockAt = scheduledKickoffAt - lockBeforeKickoffMinutes`, avec un délai non négatif de 5 minutes par défaut. Seul un match confirmé non commencé avec `now < lockAt` est admissible. Vérifier à la planification, puis de manière atomique à la publication, et à chaque restitution. À égalité ou après, rejeter même un calcul démarré à temps. Afficher l’expiration sur les rapports exportés.

Une information de début anticipé ferme immédiatement la fenêtre. Un report officiel avant fermeture annule les recommandations et tâches de l’ancien horaire ; la nouvelle programmation doit être confirmée et historisée. Une version verrouillée ne se rouvre pas. Une interruption après le début ne permet jamais de nouvelle prédiction. Sans flux en direct, un départ anticipé non signalé ne peut pas être détecté : la marge de sécurité et le refus des horaires douteux sont essentiels.

Après fermeture, aucun flux, sondage de score, statistique, cote ou alerte en cours de match. Le traitement quotidien importe uniquement les rencontres officiellement terminées. Les rencontres sans résultat définitif restent non évaluées. Une archive de clôture peut être rapprochée après coup, uniquement pour l’évaluation.

**Rythme indicatif** : synchronisation quotidienne des calendriers et résultats terminés, analyses UEFA du lundi au jeudi, championnats le vendredi et actualisations le week-end. Une composition officielle peut déclencher un dernier calcul avant fermeture. Le calendrier réel prime sur le jour de la semaine.

### 10.2. Règles de filtrage (zéro quota arbitraire)
Pas de quota de sélections. Une liste vide est valide. La restitution est manuelle et ne déclenche aucune mise.

1. **Exclusion (`SKIP`)** : fenêtre fermée, statut incertain, historique insuffisant, prix périmé ou données obligatoires manquantes.
2. **Filtre expérimental** : EV estimée ≥ `min_ev` (2,5 % initialement) et EV prudente strictement positive. Tester les bornes de l’issue sur la référence commune du § 10.4, jamais sur les offres individuelles. Si la borne prudente requise manque, retourner `SKIP`.
3. **Tri** : EV prudente décroissante. Conserver l’instant, les probabilités, la cote, le niveau de couverture, la version du modèle et le motif de sélection ou de rejet.
4. **Un seul garde-fou de corrélation** : **1 pari maximum par match**.
5. **Simulation de référence** : `FIXED_UNIT` engage exactement une unité virtuelle par sélection, sans capitalisation ni plafonnement. Pour une cote $C$, le résultat net vaut $C-1$ si l’issue est gagnante et $-1$ sinon. Exclure les rencontres non évaluables du rendement et déclarer leur nombre.

**Simulation d’exposition séparée, facultative.** Ne jamais mélanger ses résultats au rapport à unité fixe. Exiger un capital virtuel positif $K$ figé en début de semaine. Pour chaque sélection du lot, partir de $s_i=\min(1,K\,\text{max\_stake\_per\_bet})$. Si le lot est non vide, multiplier les montants par $\min(1,\max(0,K\,\text{max\_weekly\_exposure}-A)/\sum_i s_i)$, où $A$ est le cumul déjà engagé de la semaine. Comptabiliser chaque engagement une seule fois à sa validation, toutes compétitions confondues, du lundi 00:00 UTC inclus au lundi suivant exclu. Ni règlement, ni gain, ni décalage ultérieur ne libère de budget. Mesurer séparément l’exposition ouverte.

> **Statut (Lot 1A).** La simulation de référence de la V1.0 est `FIXED_UNIT`. `exposureSimulation` reste désactivée (`enabled: false`) et n’est pas implémentée avant l’Étape 2. Les deux `min(1, …)` ci-dessus n’ont pas le même rôle :
> - $\min\big(1,\max(0,K\,\text{max\_weekly\_exposure}-A)/\sum_i s_i\big)$ est un facteur de réduction proportionnelle borné à 1 : il ne peut que diminuer les montants pour respecter le budget hebdomadaire. Il est conservé.
> - $s_i=\min(1,K\,\text{max\_stake\_per\_bet})$ compare une unité virtuelle à une fraction du capital $K$ : dès que $K\,\text{max\_stake\_per\_bet}>1$ (par exemple $K=1000$ donne $15$), il ramène la mise à une unité et écrase le plafond par mise. Sa sémantique (plafond absolu en unités ou erreur d’unité) doit être arbitrée, avec un test dédié, avant toute activation.

### 10.3. Configuration JSON cible

```json
{
  "competitions": {
    "domestic": ["L1", "PL", "SA", "BUN", "LL"],
    "continental": ["UCL", "UEL", "UECL"]
  },
  "prediction": {
    "mode": "PRE_MATCH_ONLY",
    "lockBeforeKickoffMinutes": 5,
    "requireConfirmedSchedule": true,
    "regulationTimeOnly": true
  },
  "news": {
    "observationOnly": true,
    "weight": 0
  },
  "coverage": {
    "includeDomesticCupFixtures": true,
    "includeEuropeanQualifiers": true,
    "predictQualifiers": false
  },
  "bootstrap": {
    "enabled": true,
    "iterations": 300,
    "blockUnit": "CALENDAR_WEEK",
    "lowerQuantile": 0.1,
    "maxFailureRate": 0.05,
    "freezeMarketProbability": true,
    "freezeConsensusWeights": true,
    "freezeHyperparameters": true,
    "freezeOutputCalibration": true,
    "preserveOriginalTimestamps": true,
    "seed": 42
  },
  "min_ev": 0.025,
  "oddsPolicy": {
    "homeWin": { "min": null, "max": null },
    "draw": { "min": null, "max": null },
    "awayWin": { "min": null, "max": null },
    "over25": { "min": null, "max": null },
    "under25": { "min": null, "max": null },
    "bttsYes": { "min": null, "max": null },
    "bttsNo": { "min": null, "max": null }
  },
  "max_bets_per_match": 1,
  "max_bets_per_league": null,
  "max_total_picks": null,
  "simulation": {
    "mode": "FIXED_UNIT",
    "unit": 1,
    "currency": "VIRTUAL"
  },
  "exposureSimulation": {
    "enabled": false,
    "max_stake_per_bet": 0.015,
    "max_weekly_exposure": 0.10
  }
}
```

### 10.4. Plancher mathématique et meilleure offre

**Éligibilité de l’issue.** Si `oddsPolicy` définit `min` ou `max`, comparer ces bornes inclusives à la cote de référence commune $1/q_i$, où $q_i$ est la probabilité de marché sans marge du § 9, figée avant la comparaison des offres. `null` désactive la borne. Si la référence requise manque, retourner `SKIP` ; hors intervalle, écarter l’issue entière (`NO_BET`).

**Seuil de prix.** Avant fermeture, pour une même issue et une même ligne, noter $P$ la probabilité finale calibrée, $P_{bas}$ son quantile prudent et $e$ le seuil `min_ev`. Vérifier que les deux probabilités sont finies dans $]0,1]$ avant division, sinon `SKIP`. Les contraintes sont $CP\geq1+e$ et $CP_{bas}>1$.

Pour un pas de 0,01, calculer le plancher `minimumAcceptableOdds` :

$$C_{\min}=\frac{1}{100}\max\left(
\left\lceil\frac{100(1+e)}{P}\right\rceil,\;
\left\lfloor\frac{100}{P_{bas}}\right\rfloor+1
\right).$$

**Précision.** Utiliser `number` et `Float64Array` pour l’estimation statistique. Sérialiser les probabilités finales avec la représentation décimale aller-retour de `Number.toString()` et conserver la convention dans le manifeste. Lire prix et seuils comme des décimaux exacts. Pour les décisions, utiliser des fractions `BigInt` ou une bibliothèque décimale avec divisions entières dirigées. Comparer par produits croisés, sans `Math.ceil` ni `Math.floor` sur un résultat flottant. Sur une autre grille, vérifier directement les deux inégalités sur chaque prix disponible.

**Meilleure offre.** Écarter les prix périmés, non comparables ou inférieurs au plancher. Isoler toute anomalie de prix non confirmée via un contrôle de qualité distinct. `bestAvailableOdds` est la plus haute offre valide, sinon `NO_BET`. Exemple : $P=0{,}52$, $P_{bas}=0{,}50$, $e=0{,}025$ donnent un plancher de 2,01, car 2,00 annule l’EV prudente. Avec une référence de 2,05 et un plafond d’éligibilité de 2,10, l’issue est admissible. Parmi les offres confirmées à 2,00, 2,04, 2,08 et 2,12, retenir **2,12**. Après fermeture, aucune cote ne réactive une recommandation.

---

## 11. Protocole de validation et métriques

1. **Validation chronologique glissante** : entraîner sur le passé, régler les paramètres sur la période suivante et réserver un test final intact. Rejouer chaque décision à son heure réelle avec les seules informations disponibles alors. Ne jamais simuler le prix du vendredi avec une cote de clôture. Si le prix historique manque, exclure le cas du calcul de rendement et signaler la couverture.
2. **Champion / Challenger** : comparer les versions sur les mêmes rencontres et instants. Retirer une variable à la fois pour mesurer son apport. Archiver données, paramètres, versions, graines aléatoires et expériences, y compris les rejets.
3. **Mesures** : Log-Loss, Brier Score et courbes de calibration par compétition, marché, saison et horizon. Suivre couverture, rendement simulé et intervalles de confiance par blocs temporels. Après résultat définitif, calculer la CLV sur le même marché : $C_{\text{prise}}P_{\text{clôture sans marge}}-1$. Distinguer prix réellement pris et prix simulés.
4. **Tests** : vérifier les distributions, la conservation des marginales à la tolérance de troncature près, l’équivalence à Poisson pour $\rho=0$ et l’invariance de l’Over 2,5 à taux fixes. Tester avant, à et après `lockAt`, les tâches retardées, caches expirés, reports, interruptions et corrections tardives. Vérifier qu’aucune requête de suivi en direct n’est émise. Tester les seuils stricts et inclusifs du § 10.4 et la frontière hebdomadaire UTC.
5. **Validation prospective** : simuler sans engagement financier avant toute utilisation. Les performances historiques ne garantissent aucun rendement futur.
   * Les prédictions publiées sont comparées aux résultats par `engine:evaluate-published`, en lecture seule.
   * Si le coup d'envoi a changé depuis la prédiction, celle-ci est exclue avec le motif `SCHEDULE_CHANGED` : l'instant de décision et le verrou ne correspondent plus au match joué. Une nouvelle prédiction, publiée sur le nouvel horaire, reste évaluable. Les exclusions sont comptées par motif, jamais masquées.

### 11.1. Référence de clôture

Après résultat définitif uniquement, importer depuis les archives le dernier instantané pré-match complet et valide de l’opérateur de référence fixé à l’avance, dans $[H-15\,\mathrm{min},H[$ où $H$ est le coup d’envoi effectif confirmé. Utiliser l’heure de cotation, pas celle de l’import. Exiger la même rencontre, le même marché, la même issue, la même ligne et les mêmes règles de règlement à 90 minutes. Un Over 2,5 n’est comparable ni à 2,25 ni à 2,75. Retirer la marge sur les issues simultanées de cet opérateur. Sans horaire fiable ou référence exacte, enregistrer `CLV = null` et publier la couverture. Aucun sondage après verrouillage, aucune réinjection dans la décision évaluée.

### 11.2. Couverture et reproductibilité

Séparer trois périmètres dans chaque rapport et indiquer leurs effectifs :

1. **Évaluation probabiliste** : Log-Loss, Brier et calibration sur les résultats admissibles, sans exiger de cotes. Distinguer les reconstructions à disponibilité estimée.
2. **Comparaison au marché** : inspecter les colonnes des CSV `football-data.co.uk` par saison et compétition. Comparer le 1N2 et l’Over/Under 2,5 lorsque les issues correspondantes sont complètes. Sans flux de prix BTTS, limiter ce marché à l’évaluation probabiliste. Une colonne de clôture non horodatée est une référence descriptive, pas un prix disponible à la décision.
3. **Évaluation temporelle stricte** : exiger des données dont la disponibilité à $T$ est prouvée. Pour le rendement, exiger aussi un prix d’exécution contemporain. Pour la CLV, exiger en plus la clôture du § 11.1 ; sans heure de cotation vérifiable dans la fenêtre, conserver `CLV = null`. Exclure les disponibilités estimées de ce périmètre.

Conserver un manifeste immuable par expérience : `experimentId`, `modelVersion`, `datasetVersion`, `configurationVersion`, `featureVersion`, `runtimeVersion`, `randomSeed`, `decisionAt`, `createdAt`, convention de sérialisation et empreintes des entrées. Pour une expérience glissante, rattacher chaque décision à son instantané et à son instant de décision. Les identifiants doivent résoudre les données exactes utilisées, pas leur dernière révision.

Tests de régression : exclure le résultat de 15 h à 15 h 55 et une publication ingérée trop tard ; comparer le gradient normalisé aux différences finies avec a priori non nul ; vérifier les quatre signes de saturation et l’absence d’effet pour une recrue sans minutes ; accepter 285 succès mais pas 284 ; vérifier que $e=0{,}09$ et $P=0{,}50$ donnent exactement 2,18 pour le seuil non strict, et que le seuil strict exclut l’égalité.

## 12. Livraison et critères d’acceptation

### Étape 1 — Chaîne complète sur L1, PL et SA

Importer les historiques `football-data.co.uk` et calendriers `football-data.org`, résoudre les identités, appliquer l’éligibilité et `lockAt`. Comparer Poisson, Dixon-Coles en deux étapes avec $w=0$, Elo 1N2 et référence multiplicative. Sans xG, UEFA, LLM ni bootstrap : produire un rapport chronologique de probabilités, sans simuler le filtre prudent avec une borne fictive.

**Acceptation** : exécutions reproductibles à partir du manifeste, comparaisons à périmètre constant, aucune fuite temporelle ni requête en direct, tests du verrou et des invariants réussis. Pour la matrice de scores, vérifier séparément la normalisation des trois marchés (sept issues : 3 + 2 + 2). Produire le rapport du § 11.2, y compris les périmètres sans données, le temps CPU et la mémoire.

### Étape 2 — Enrichissement et extension à BUN et LL

Ajouter les xG ajustés et recalibrés, la double temporalité, les variantes de retrait de marge, le consensus et le bootstrap. Activer la simulation à unité fixe du § 10 sur les périmètres temporels validés.

**Acceptation** : comparer chaque variante à sa référence hors échantillon, documenter les ablations, la stabilité du quantile, les échecs de convergence et la couverture des prix. Vérifier l’égalité des résultats à graine fixe quel que soit le nombre de workers.

### Étape 3 — UCL, UEL, UECL et actualités

Intégrer les ligues de contexte, affiliations historiques, écarts de niveau, formats versionnés, fatigue et confrontations aller-retour. Archiver les événements RSS et LLM en observation seule.

**Acceptation** : tester divisions successives, graphe déconnecté, terrain neutre, inversion domicile/extérieur au retour et formats historiques. Vérifier qu’un changement des sorties LLM en observation ne modifie aucune prédiction ni décision. Évaluer leur contribution exclusivement en prospectif.

La rentabilité n’est pas un critère de livraison. Un résultat négatif reproductible doit être publié au même titre qu’une amélioration.