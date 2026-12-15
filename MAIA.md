# Fork Maia d'Artifact Server

Fork de [plannotator/artifact-server](https://github.com/plannotator/artifact-server) (MIT / Apache 2.0),
branche `maia`, partie de la version 0.1.2 amont (`main` = amont). Ce fichier liste ce qui diffère de
l'amont et pourquoi. Déploiement chez Maia : VPS-8, `artefacts.maia-ia.com`.

## Demandes de fusion amont reprises

| PR amont | Sujet | Pourquoi |
|---|---|---|
| n° 144 | Gestion des membres : réactivation, nom affiché, changement de rôle | Administrer les personnes sans toucher à la base |
| n° 91 | Admission automatique à la connexion OIDC (`ARTIFACT_SERVER_OIDC_AUTO_ADMIT`, `ARTIFACT_SERVER_OIDC_ALLOWED_EMAIL_DOMAINS`) | Les collègues connectés par l'OIDC de Maia n'ont plus besoin d'être admis à la main |
| n° 93 | Jeton d'envoi : un client MCP envoie les fichiers sans connaître la clé | Les bots passent par la passerelle Obot, qui garde la clé |
| n° 82 | Mémorisation du mode Interact / Annotate | Confort de lecture |
| n° 81 | Liens d'ancre (`#section`) dans la revue : défilement dans le document | Un sommaire cliqué affichait « This content is blocked » à la place de la page |

Pas reprise : la n° 88 (propriétaire par page et accès `restricted`). Le partage par personne est conçu à part, voir « Partage par personne » plus bas ; la n° 88 a seulement servi à repérer où poser les contrôles d'accès.

Conflit résolu à la reprise de la n° 91 : les n° 144 et 91 utilisaient toutes deux l'identifiant de conformité
`AUTH-029`. Les exigences de la n° 144 gardent AUTH-029 à AUTH-031 ; celles de la n° 91 sont renumérotées
`AUTH-032` (spécification, tests et fichier de test `auth-032-identity-repository.test.ts`). Si l'amont fusionne
ces PR avec d'autres numéros, il faudra réaligner.

## Changements propres à Maia

- **Liens d'une page dans la revue.** Un lien qui ne pointe pas vers une ancre faisait naviguer le cadre sandboxé,
  ce que la CSP du cadre de revue (sans `frame-src`) refuse : Chrome affichait « This content is blocked ». Un script
  injecté dans le document (`apps/web/src/review-frame/outbound-links.ts`, posé par `base-href.ts` après celui des
  ancres) retient le clic ; le cadre de revue le transmet à l'application (message `as-review-open-link`).
  L'application (`apps/web/src/review/review-preview.tsx`) affiche dans la revue un fichier du même artefact
  (adresse `…&path=<fichier>`, bouton Retour compris ; « File not found » s'il manque à la version) et ouvre toute
  autre adresse `http`, `https` ou `mailto` dans un nouvel onglet. Le fragment d'un lien vers un autre fichier
  (`autre.html#section`) n'est pas suivi. Les cadres (`<iframe>`) intégrés dans une page restent bloqués.
- **Ouverture en mode Interact.** Une page HTML s'ouvre en lecture (Interact), pas en Annotate
  (`apps/web/src/review/review-app.tsx`, `apps/web/src/review-frame/review-frame.tsx`). Le choix fait ensuite
  est gardé dans le navigateur (clé `artifact-review-html-mode`, `annotate` ou `interact`, absente tant que
  personne n'a choisi). Les scénarios Playwright démarrent en Annotate via `startBrowserFixture`
  (option `annotateByDefault`) ; `tests/browser/review-default-interact.spec.ts` vérifie le nouveau défaut.
- **Durée de la session du navigateur : réglage.** `ARTIFACT_SERVER_SESSION_LIFETIME_HOURS` (nombre entier d'heures,
  1 à 8760 ; absent = 12, comportement d'origine) fixe combien de temps une personne reste connectée avant d'être
  renvoyée vers le fournisseur d'identité (`src/lifecycle/runtime-configuration.ts`, modes compact et stockage externe ;
  la valeur par défaut est dans `src/core/installation-identity.ts`). L'amont écrit 12 heures en dur, ce qui impose
  de se reconnecter deux fois par jour. Pour Maia : `720` (30 jours). Variable passée par les fichiers `packaging/compose/` ;
  voir `docs/deployment.md` (section « Durée de la session du navigateur »). Non ajoutée aux déploiements Helm,
  Cloudflare, AWS et GCP (non utilisés par Maia).
- **Contenu du même site : option explicite.** `ARTIFACT_SERVER_ALLOW_SAME_SITE_CONTENT=true` (défaut `false`,
  comportement d'origine) désactive seulement la comparaison des domaines enregistrables entre l'origine et le
  domaine de contenu (`src/lifecycle/runtime-configuration.ts`, modes compact et stockage externe, variable
  passée par les fichiers `packaging/compose/`). Elle remplace le correctif d'image `patch-meme-domaine.mjs`
  du dossier `projects/artefacts/` de maia-infra (image `artefacts-maia:0.1.2-memedomaine`) : plus besoin de
  modifier le JavaScript compilé, il suffit de construire ce fork et de poser la variable. Le risque est décrit
  dans `docs/deployment.md` (section « Servir le contenu depuis le même site »). Non ajoutée aux déploiements
  Helm, Cloudflare, AWS et GCP (non utilisés par Maia).
- `project/evidence/local-foundation.json` : rapport régénéré par `pnpm test` sur cette branche.

## Partage par personne

Un propriétaire voit et gère toutes les pages ; un invité ne voit que les pages partagées à son e-mail. Spécification et
exigences de conformité : `project/spec/artifact-sharing-spec.md` (SHR-001 à SHR-011).

### Modèle

| Notion | Règle |
|---|---|
| Propriétaire | Rôle `administrator` existant : voit et gère tout, gère les personnes et les partages. |
| Invité | Nouveau rôle `guest`. Ne voit que les pages partagées, n'en crée aucune, ne crée pas de projet, ne change ni visibilité, ni étiquettes, ni versions, ni partages, n'utilise ni agents ni distribution ni historique Git. Sans partage : liste vide (« No artifacts shared with you yet »). |
| `member` | Reste dans le code (compatibilité, aucune donnée touchée) ; plus proposé dans les écrans, affiché « Member (legacy) » sur les lignes qui l'ont. |
| Partage | Une ligne par page et e-mail (minuscules) : droit, créé par, dates. L'e-mail n'a pas besoin d'avoir servi à se connecter. Table `artifact_shares` : SQLite (schéma 14) et PostgreSQL (migration 13). |
| Droits | `read` : voir la page et ses versions. `comment` : en plus lire et écrire des commentaires. `edit` : en plus publier une nouvelle version de CETTE page (jamais une autre page, jamais gérer le partage). |
| Qui partage | Les propriétaires, et les clés de service avec `artifact:manage:any` ou la nouvelle capacité `artifact:share`. |
| Page non partagée | Répond comme une page absente (404). Un droit trop bas répond 403. |
| Lien public | Réglage `public_link` inchangé ; un invité ne liste pas une page publique sans partage. |

Partager avec un e-mail qui n'est pas encore membre l'admet comme invité actif : la personne apparaît dans Réglages > People
(avec son nombre de pages) et peut se connecter. Une personne désactivée n'est pas réactivée par un partage.

### Effet immédiat

Les droits sont relus en base à chaque requête. Retirer un partage met fin aux sessions de contenu (`*.pages.maia-ia.com`) de
la personne pour cette page ; désactiver une personne, ou la passer invité, met fin à toutes ses sessions de contenu
(suppression des lignes `content_sessions` et `content_bootstraps`, dont les baux d'aperçu). Les sessions de contenu restent de
toute façon limitées à 15 minutes.

### Réglages

| Variable | Défaut | Effet |
|---|---|---|
| `ARTIFACT_SERVER_OIDC_AUTO_ADMIT_ROLE` | `member` | Rôle donné à la première connexion admise (avec `ARTIFACT_SERVER_OIDC_AUTO_ADMIT=true`). `guest` ou `member` seulement ; `administrator` et toute autre valeur font échouer le démarrage. Pour Maia : `guest`. |

### API HTTP

| Route | Rôle |
|---|---|
| `GET /api/v1/artifacts/:id/shares` | Liste des partages de la page. |
| `PUT /api/v1/artifacts/:id/shares` | `{email, permission}` : crée ou change un droit en place. |
| `DELETE /api/v1/artifacts/:id/shares?email=` | Retire un partage (le corps `{email}` est aussi accepté). 204. |
| `GET /api/v1/members` | Ajoute `sharedArtifactCount` à chaque personne. |
| `POST /api/v1/members`, `POST /api/v1/members/:id/role` | Acceptent `guest`. |
| Confirmation de publication | La cible `new_artifact` accepte `share: [{email, permission}]`. |
| `GET /api/v1/artifacts/:id` | Ajoute `viewerPermission` (`read`, `comment`, `edit` pour un invité ; `null` sinon). |

### MCP et CLI

- MCP : `share: [{email, permission}]` sur la cible `new_artifact` de `artifact_commit_upload` (c'est la validation qui crée la
  page) ; outils `artifact_share_list`, `artifact_share_set` (change le droit sans retirer puis rajouter),
  `artifact_share_remove`.
- CLI : `artifactserver publish ... --share email:permission`, répétable, pour une nouvelle page seulement.
- Une publication avec liste de partage par une clé sans le droit de partager est refusée avant toute écriture.

### Interface

Fenêtre Share (`review-share.tsx`) : section « People with access », champ e-mail, menu Read / Comment / Edit, Add ; chaque
personne a son menu de droit (appliqué aussitôt) et Remove ; les propriétaires sont listés « Full access ». Réglages > People
(`settings-members.tsx`) : ajout avec rôle Owner ou Guest, menu de rôle sur chaque ligne, pages partagées pour un invité,
Remove (désactivation). Aucune nouvelle feuille de style : les blocs reprennent les composants et les valeurs du thème.

### Limites connues

- Le déploiement Cloudflare D1 (`deploy/cloudflare`) n'implémente pas le partage : ses méthodes refusent explicitement. Il ne
  compile déjà plus depuis la reprise de la PR 144 (méthodes d'identité manquantes) ; non utilisé par Maia.
- Un invité n'a pas de clé d'API personnelle. Une clé personnelle créée pour une personne qui devient invité ensuite n'est pas
  révoquée automatiquement.
- Aucun e-mail n'est envoyé à l'invité : le lien de la page se copie dans la fenêtre Share.
- Pas de partage « à un groupe » ni de lien d'invitation.

## Suivi de la dernière version, déplacement entre projets, sélection de texte

Trois demandes d'usage, traitées ensemble.

### Suivi de la dernière version

Avant, `links.review` contenait `&version=<id>` et la page de lecture réécrivait la version courante dans l'adresse : un onglet
restait sur l'ancienne version, même après F5.

| Sujet | Règle |
|---|---|
| Lien à donner | `links.latestReview` : `/review?artifact=&project=&view=focus`, sans `version`. Présent à la publication (HTTP, MCP, CLI), dans `GET /api/v1/artifacts/:id` (`links.latestReview`), dans `artifact_get` (`links.latestReview`) et `artifact_open` (`latestReviewUrl`). `links.review` reste exact (version figée, contrat amont). |
| Suivi | La page suit la dernière version quand l'adresse n'a pas de `version` ou que la version affichée est la courante. Une ancienne version choisie dans l'historique reste affichée, et son `version` reste dans l'adresse. |
| Adresse | En suivi, `replaceState` n'écrit pas `version` : F5 et favori ouvrent toujours la dernière version. |
| Cadence | Relecture toutes les 20 s (`versionFollowIntervalMilliseconds`), rien quand l'onglet est caché, une relecture au retour sur l'onglet (`visibilitychange`, déjà géré par `useCommentPoll`). Les artefacts liés à un fichier gardent 7 s. |
| Bascule | « Nouvelle version affichée » (zone `role="status"` toujours présente, effacée après 8 s). Si un commentaire est en cours de saisie (brouillon non vide pour cette page), la page ne bascule pas : « Une nouvelle version est disponible. » avec le bouton « Afficher la nouvelle version ». |
| Code | Logique pure dans `apps/web/src/review/version-follow.ts`, testée par `tests/client/version-follow.test.ts`. |

Les consignes MCP (`agentInstructions`, descriptions d'outils), `docs/mcp.md`, `docs/cli.md` et le skill `skills/artifact-server`
recommandent `links.latestReview`. `links.artifact` (`/artifacts/<id>`) ne marche que pour une page publique (`CONTENT_NOT_PUBLIC`
sinon) : les consignes disent de ne pas le donner pour une page privée. Pour une personne connectée, `/artifacts/<id>` d'une page
privée redirige maintenant (302) vers le `/review` sans `version` ; sans session, l'erreur `CONTENT_NOT_PUBLIC` reste.

Limite : un texte en cours de saisie dans la fenêtre de commentaire de la page elle-même (mode Annotate, avant envoi) n'est pas
vu par la détection de brouillon ; seuls les brouillons de la colonne de commentaires le sont.

### Déplacer une page vers un autre projet

| Élément | Détail |
|---|---|
| HTTP | `POST /api/v1/artifacts/:artifactId/move`, corps `{projectId, expectedCurrentVersionId}` (`projectId` = projet de destination), en-tête `Idempotency-Key` facultatif. Réponse : état de la page (`artifact`, `version`, `replayed`, `links` avec `latestReview`). 404 si la page ou le projet n'existe pas, 409 si la version a changé, si le projet est archivé ou si des commentaires sont tenus par un envoi à un agent non livré, 403 sans droit. |
| Droits | Propriétaire (rôle `administrator`) ou clé avec `artifact:manage:any` (`requireArtifactMove`). Un invité ne peut pas. |
| MCP | `artifact_move` : `{artifactId, targetProjectId, expectedCurrentVersionId, idempotencyKey?}`. |
| CLI | `artifactserver move <page> --project <destination> (--expected-version <id> | --from-project <id>)`. |
| Interface | Panneau de détails, ligne « Project » : un menu pour choisir le projet (propriétaires seulement). La page reste ouverte et le catalogue suit. |
| Ce qui suit la page | Identifiant, versions et jetons de contenu, commentaires et réponses, partages, étiquettes, sessions et amorces de contenu, historique des actions (une ligne `move` est ajoutée), enregistrements d'idempotence (sauf si la même clé existe déjà dans la destination : supprimés), état Git history. |
| Répété | Déplacer vers le projet où la page est déjà ne fait rien (`replayed: true`, pas de ligne d'historique). |

SQLite : les déclencheurs `*_project_update` qui interdisent de changer le projet d'une ligne sont gardés, mais laissent passer la
page dont l'identifiant figure dans `artifact_move_grants`, table remplie puis vidée par la transaction du déplacement
(schéma 15). PostgreSQL : migration 14 `artifact_move`, qui autorise `move` dans `actions` et rend différables les clés
étrangères composites qui contiennent `project_id` ; le déplacement les vérifie au commit. D1 (Cloudflare) refuse
explicitement, comme pour le partage.

Identifiant de page sans `projectId` : l'identifiant d'une page est global, donc toute requête HTTP ou tout outil MCP qui porte un
`artifactId` retrouve le projet de la page (`locateArtifactProject`, `src/application/project-management.ts`) : lecture, versions,
commentaires, partages, sessions de contenu, comparaison, changement de visibilité ou d'étiquettes, restauration, suppression,
fichiers liés. Les contrôles de droits sont ceux d'avant ; une page absente et une page que l'appelant ne peut pas voir
répondent la même 404, et un `projectId` fourni qui n'est pas celui de la page reste une 404. Lister les pages, préparer un
envoi et créer une page exigent toujours un projet dès qu'il y en a plusieurs actifs, ainsi que l'historique Git. Les
commentaires d'un envoi déjà livré gardent leur ligne d'envoi dans l'ancien projet.

### Sélection de texte dans la page de lecture

Le visualiseur ouvrait la fenêtre de commentaire dès qu'un texte était sélectionné (mode `comment`) et lui donnait le focus, ce qui
empêchait de copier. En mode Interact (lecture, par défaut), `viewerModeFor` choisit maintenant le mode `selection` du visualiseur :
la sélection fait seulement apparaître une petite barre « Copy / Comment » près du texte, sans prendre le focus ni effacer la
sélection (Cmd+C et menu du clic droit marchent). Commenter exige un clic sur « Comment », ou le mode Annotate activé volontairement
(qui garde l'ouverture immédiate). Taper une lettre après une sélection n'ouvre plus de commentaire hors mode Annotate
(`isTypeToCommentOutsideAnnotate`, `apps/web/src/review-frame/selection-policy.ts`, `tests/client/review-selection-policy.test.ts`).

## Données de page

Les pages interactives publiées par les bots (validation de réponses, formulaires, « consigne pour le bot ») enregistrent
leurs choix sur le serveur, rattachés à la **page** et non à une version : ils survivent aux nouvelles versions, le bot les lit
avec un outil au lieu que HP copie et colle un message. Avant, la page utilisait `localStorage`, perdu à chaque version
(chaque version est servie sur sa propre origine `<jeton>.pages.maia-ia.com`) et illisible par le bot.

### Côté page (hôte de contenu)

| Route (même origine que la page) | Rôle |
|---|---|
| `GET /__artifact-data` | Toutes les entrées : `{artifactId, entries: [{key, value, revision, updatedAt, updatedBy: {name, principalId}}]}`. |
| `GET /__artifact-data/<clé>` | Une entrée `{artifactId, entry}`, ou 404 `ARTIFACT_DATA_NOT_FOUND`. |
| `PUT /__artifact-data/<clé>` | Corps `{"value": <JSON>}` (`Content-Type: application/json`) ; répond `{artifactId, entry}`. |
| `DELETE /__artifact-data/<clé>` | 204, même si la clé n'existait pas. |
| `GET /__artifact-data.js` | Petit script facultatif : `window.artifactData.get/set/list/remove` (promesses, erreurs `ArtifactDataError` avec `status` et `code`). |

Usage en trois lignes :

```html
<script src="/__artifact-data.js"></script>
<script>await artifactData.set("reponse-12", {choix: "valider"});</script>
<script>const saved = await artifactData.get("reponse-12"); /* valeur ou undefined */</script>
```

| Sujet | Règle |
|---|---|
| Authentification | La session de contenu du navigateur (cookie `__Host-artifact_content`, `SameSite=Strict`), ou, dans Review (page dans une iframe sandbox sans origine), le bail `review-…` du nom d'hôte avec CORS ouvert sans cookie. Les droits sont relus en base à chaque requête : propriétaire et administrateur lisent et écrivent ; un invité lit avec `read`, écrit avec `comment` ou `edit` ; sans session (page publique comprise) : 401. Une session qui n'est pas celle d'une personne active (clé de service) : 403. |
| Origine | Requête avec cookie : `Sec-Fetch-Site` doit valoir `same-origin`, `Origin` (obligatoire en écriture) doit avoir le même hôte que la page, `Content-Type: application/json` en écriture. WHY : `SameSite=Strict` laisse passer les autres pages du même domaine enregistrable, et chaque version a son hôte. |
| Limites | Clé de 1 à 128 caractères (`A-Za-z0-9_.:@~-`, qui commence par une lettre, un chiffre ou `_`), valeur de 262144 octets de JSON au plus, 500 clés par page, sinon 413 `ARTIFACT_DATA_LIMIT_EXCEEDED` ; clé ou JSON invalide : 422. |
| Dernier qui écrit gagne | `revision` compte les écritures de la clé ; pas de fusion ni d'écriture conditionnelle. |
| Durée | Le bail Review (`review-…`) et la session de contenu durent 15 minutes à partir de leur émission ; l'usage ne les prolonge pas (vérifié par horloge simulée). Dans Review, sur un 401 le script demande un nouveau bail à l'onglet Review ouvert (message `artifact-data/lease-request` vers la page parente, relayé par `/review-frame` jusqu'à `review-preview.tsx`, qui rappelle `POST …/preview-leases` avec la session de la personne), adopte le nouveau nom d'hôte et rejoue la requête une seule fois ; une page fermée ne peut plus demander et perd son accès. Refus ou silence de Review (10 s) : `ArtifactDataError` `SESSION_EXPIRED`. Une page ouverte directement sur son hôte (lien brut, ouverte sans `opener`) n'a personne à qui demander : 401 après 15 minutes jusqu'à ce que la personne la rouvre. |
| Chemin réservé | `/__artifact-data*` n'est jamais servi depuis les fichiers publiés. |
| Journal | Une ligne `data_set` ou `data_delete` par écriture (supprimer une clé absente n'écrit rien). |

### Côté agents

| Surface | Forme |
|---|---|
| HTTP | `GET /api/v1/artifacts/:id/data`, `GET`, `PUT` (`{"value": …}`), `DELETE` sur `/api/v1/artifacts/:id/data/:clé`. L'identifiant de page suffit (`projectId` facultatif). |
| MCP | `artifact_data_list`, `artifact_data_get`, `artifact_data_set`, `artifact_data_delete` ; `artifact_capabilities.pageData` donne les limites. Les consignes MCP et le skill disent aux agents d'enregistrer les choix avec les données de page, jamais avec `localStorage`. |
| CLI | `artifactserver data list|get|set|delete <page> [clé] [--json <valeur> | --file <chemin>]`. |
| Droits | Lecture : `artifact:read` (ou propriétaire, ou invité avec partage). Écriture : propriétaire, clé `comment:write` ou `artifact:manage:any`, invité avec `comment` ou `edit`. Page de projet archivé : lecture seulement. |

Stockage : table `artifact_data (artifact_id, key, value_json, revision, updated_at, updated_by_principal_id, updated_by_name)`,
**sans colonne de projet**, donc le déplacement d'une page ne touche à rien ; la suppression d'une page efface ses valeurs dans la
même transaction. SQLite (schéma 16) et PostgreSQL (migration 15 `artifact_data`, qui autorise aussi `data_set` et `data_delete`
dans `actions`). D1 (Cloudflare) refuse explicitement, comme pour le partage.

CSP : l'hôte de contenu n'envoie aucune politique de sécurité de contenu sur les fichiers des pages (inchangé) ; les réponses de
l'API de page portent `Content-Security-Policy: default-src 'none'`. Dans Review, la page tourne sous la politique de
`/review-frame` (inchangée), dont `connect-src` autorise déjà les hôtes de contenu et leurs baux.

## Vérifications

Faites sur le Mac : `pnpm typecheck`, `pnpm lint`, `pnpm build`, `pnpm test` (voir `project/evidence/local-foundation.json`),
`conformance:validate`, `conformance:tests`. Pour les données de page : `tests/conformance/artifact-page-data.test.ts` (API de page,
droits, origine, limites, déplacement, suppression, bail Review, script), les outils MCP dans `tests/conformance/mcp-modern-http.test.ts`
et `tests/cli/data-cli.test.ts`. La migration PostgreSQL 15 et les écritures PostgreSQL ont été rejouées sur PGlite (moteur Postgres réel
embarqué, hors dépôt) ; `moveArtifact` lui-même ne passe pas sur PGlite dans ce montage (« prepared statement already exists », avec ou
sans ce changement), le maintien des données au déplacement a donc été vérifié en SQL équivalent.
Non faites : `pnpm verify:iteration` et tout ce qui exige Docker (compose, image OCI, Helm, Postgres réel),
et les scénarios Playwright (`pnpm test:web`). Le script de page n'a pas été exécuté dans un vrai navigateur (un contexte `vm` avec un
`fetch` simulé le couvre), ni l'affichage dans Review.
