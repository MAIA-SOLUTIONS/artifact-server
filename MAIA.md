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

Pas reprise : la n° 88 (le partage par personne sera conçu à part).

Conflit résolu à la reprise de la n° 91 : les n° 144 et 91 utilisaient toutes deux l'identifiant de conformité
`AUTH-029`. Les exigences de la n° 144 gardent AUTH-029 à AUTH-031 ; celles de la n° 91 sont renumérotées
`AUTH-032` (spécification, tests et fichier de test `auth-032-identity-repository.test.ts`). Si l'amont fusionne
ces PR avec d'autres numéros, il faudra réaligner.

## Changements propres à Maia

- **Ouverture en mode Interact.** Une page HTML s'ouvre en lecture (Interact), pas en Annotate
  (`apps/web/src/review/review-app.tsx`, `apps/web/src/review-frame/review-frame.tsx`). Le choix fait ensuite
  est gardé dans le navigateur (clé `artifact-review-html-mode`, `annotate` ou `interact`, absente tant que
  personne n'a choisi). Les scénarios Playwright démarrent en Annotate via `startBrowserFixture`
  (option `annotateByDefault`) ; `tests/browser/review-default-interact.spec.ts` vérifie le nouveau défaut.
- **Contenu du même site : option explicite.** `ARTIFACT_SERVER_ALLOW_SAME_SITE_CONTENT=true` (défaut `false`,
  comportement d'origine) désactive seulement la comparaison des domaines enregistrables entre l'origine et le
  domaine de contenu (`src/lifecycle/runtime-configuration.ts`, modes compact et stockage externe, variable
  passée par les fichiers `packaging/compose/`). Elle remplace le correctif d'image `patch-meme-domaine.mjs`
  du dossier `projects/artefacts/` de maia-infra (image `artefacts-maia:0.1.2-memedomaine`) : plus besoin de
  modifier le JavaScript compilé, il suffit de construire ce fork et de poser la variable. Le risque est décrit
  dans `docs/deployment.md` (section « Servir le contenu depuis le même site »). Non ajoutée aux déploiements
  Helm, Cloudflare, AWS et GCP (non utilisés par Maia).
- `project/evidence/local-foundation.json` : rapport régénéré par `pnpm test` sur cette branche.

## Vérifications

Faites sur le Mac : `pnpm typecheck`, `pnpm lint`, `pnpm build`, `pnpm test` (107 fichiers, 389 tests),
`conformance:validate`, `conformance:tests`.
Non faites : `pnpm verify:iteration` et tout ce qui exige Docker (compose, image OCI, Helm, Postgres),
et les scénarios Playwright (`pnpm test:web`).
