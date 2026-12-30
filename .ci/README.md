# Local verification and Actions costs

Run affected checks after the final edit, before pushing. Install documented
dependencies first. Never substitute production mutations or deployments for tests.

## Automatic local verification

Run `node .ci/install-hooks.mjs` once in every checkout. The installer preserves existing custom hooks and Husky. If another hook manager is present, integrate `node .ci/verify-local.mjs --pre-push` into its pre-push hook while preserving its checks and stdin.

After committing the intended changes, run:

```sh
node .ci/verify-local.mjs
```

The verifier checks the approved workflow inventory and runs every command in `.ci/local-ci.json` for the exact clean, committed HEAD being pushed. Missing tools, failed checks, another pushed revision, or tracked/untracked source changes stop the push. Checks do not install dependencies. Fix failures locally and record the tested SHA and results. Never bypass the hook. Tags and branch deletions retain their existing exemption. These are checkout-local hooks, not server-side merge rules.

The verifier removes inherited Git routing variables and blanks credential-like deployment/provider environment values for child checks. Reviewed placeholder values are explicit in the profile. This is not a network sandbox, and frameworks may load their normal environment files. The reviewed verification commands must stay separate from deployment, provider calls and paid smoke tests.

## Setup

- Node 22 and npm ci using the unchanged root workspace lock. Mobile workspace dependencies must be installed.
- The three mobile checks use the existing hosted mobile job's 6 GiB V8 heap limit (`NODE_OPTIONS=--max-old-space-size=6144`); allow enough local memory and run them sequentially.
- The Next verification step uses a 4 GiB V8 heap (`NODE_OPTIONS=--max-old-space-size=4096`), because its built-in TypeScript worker exceeds Node 22's default 2 GiB heap. Compiler, type and build checks remain enabled; run builds sequentially with adequate local memory.
- The template editor check builds every design with the template's own locked packages. Run `npm ci --omit=dev` in `astro-site-template` once per checkout, and have Chrome or Edge installed (or set `TENDSO_CHECK_BROWSER` to the browser program file). It compares with the baseline on `origin/main`, so fetch main first. It stops with the command to run when something is missing; it is never skipped.
- No root build lifecycle is run because it performs nested npm install. Expo checks are local exports, never EAS/Convex deployments.

## Automatic application checks

- Frontend build guard regressions: `node --test .ci/build-tendso-cases.mjs .ci/build-next-chunks-cases.mjs .ci/build-mobile-cases.mjs .ci/dependency-watch-roots-cases.mjs`
- Template guards: `npm run check:templates`
- Template editor check cases: `node --test scripts/template-editor-check.cases.mjs`
- Price Board split-word check: `node --test scripts/price-board-words.cases.mjs` (builds that design and opens it in Chrome or Edge)
- Template editor check: `node scripts/check-template-editor.mjs` (about one to two minutes)
- Web TypeScript: `npm run typecheck`
- Web lint with reviewed existing-error baseline: `node .ci/check-lint-baseline.mjs`
- Baseline behavior tests: `node --test .ci/lint-baseline-cases.mjs`
- Web unit tests: `npm run test:unit -- --runInBand`
- Convex unit tests: `npm run test:convex -- --maxWorkers=1`
- Mobile TypeScript: `npm run mobile:typecheck`
- Mobile unit tests: `npm run mobile:test -- --runInBand`
- Mobile local bundles: `node .ci/build-mobile.mjs` (runs the unchanged `npm run mobile:bundle` chain)
- Next production build without installer lifecycle: `node .ci/build-next.mjs`

Any live, browser, native-platform or release validation required by the changed area remains required separately. Preserve the hosted checks and release/deployment safeguards.

## Existing lint debt

Following the agreed baseline-and-block-new-errors rollout approach, `.ci/lint-baseline.json` records 725 existing errors (659 exact fingerprints) from main `3ef820093235c477a38ef75a3cb0ebd7c16ea9b2`. Native ESLint inspected 1,270 files and reported 451 warnings and no parser failures. Every allowed error belongs to one of 116 tracked files whose Git blob is unchanged from that main commit; no new CI finding is allowed. The six errors in `.astro` declarations are in already tracked main files, not transient build output.

ESLint still runs its unchanged rules over the repository. New, changed or duplicate errors fail, and resolved errors require removal of their stale allowances. Fingerprints include exact source-line hashes, rule/message/columns and occurrence counts; a parser failure also fingerprints the full file. There is no refresh command. `npm run lint` remains strict and still reports the existing debt. Warnings retain their original non-blocking severity. This is an adoption baseline, not a claim that the application is lint-clean. All other profile gates, including strict TypeScript, tests and builds, remain required.

Diagnostic location lines use `<repo>/relative/path` so the reviewed findings match in different checkouts and operating systems. Only the reported file's absolute location line and physical CRLF line endings are normalized; diagnostic wording, code frames, unrelated paths, source hashes and occurrence counts remain exact. Eleven baseline regression cases cover portability and rejection of new or changed errors.

## Existing template debt

`scripts/template-editor-baseline.json` lists what older website designs still do wrong in the editor: words no field holds, inputs that change nothing, sections that stay when empty, and content wider than the screen. `scripts/check-template-editor.mjs` builds all designs and compares. A new problem fails, a fixed one has to leave the list (`--prune` does that and nothing else), and once main has the file no entry may be added to it. There is no refresh command. It runs only here, not in `check:templates`, because the hosted template job installs no packages. See sections 9 and 10 of `docs/MAKING-A-TEMPLATE.md`.

## Repository boundaries

- Root build performs nested npm install --omit=dev then Next build; preserve deployment recipe and review lockfile behavior before changing it.
- Mobile bundle and frontend verification need controlled environment; do not deploy Convex/Expo in local check.
- Public repo standard hosted Actions compute is free; fewer runs reduce noise/quota usage but may not reduce billed dollars.

## Approved workflows

Current configuration: Selective mobile paths, manual entry, and fast dependency-free template checks remain. Check-only jobs now skip drafts, run when marked ready, and cancel superseded checks.

`.ci/workflows.json` records the complete approved YAML workflow inventory using
Git blob IDs. The guard rejects new, changed, renamed or removed workflows.
An owner request must authorize policy changes. Review triggers, matrix size,
draft gates, cancellation groups, required statuses and release/deploy dependencies.
Never refresh the list just to silence a failure. After review, record final
staged blob IDs from `git ls-files --stage -- .github/workflows` in the same commit.

These controls add no Actions workflow. Existing release/deploy entrypoints keep
their behavior. The standalone `.ci/check-workflows.mjs` command validates workflow policy only.
The installed pre-push hook invokes `.ci/verify-local.mjs`, which also runs the
repository-specific application checks. Neither command installs dependencies or
deploys; the policy checker itself needs no app dependencies or GitHub credentials.

## Hook integration

See Automatic local verification above. Install the hook in every checkout. Existing hook managers and checks are preserved.

## Verify the policy

```sh
node .ci/check-workflows.mjs
node --test .ci/check-workflows.test.mjs
```

The first command checks committed HEAD and its committed policy;
`--ref COMMIT` checks another commit. The local verifier requires the pushed branch commit to be the exact checked-out
HEAD in a clean checkout. It refuses a different branch or an old revision. Tags, branch deletions and
empty updates skip the guard so release/cleanup operations keep working.
Commit the reviewed policy with workflow changes before pushing. Fixture tests
use disposable Git repositories and no hosted CI.

## Next build portability

The reviewed build helper runs the Next CLI directly. On Windows when dependencies are on another drive, it projects exact committed regular files onto that drive, binds workspace dependencies to that same source, checks every source hash after the build, and cleans only its newly created directory. It excludes ignored local environment files from that projection and refuses tracked source/configuration rewrites. It never installs, runs package lifecycle scripts, or deploys.

This repo-specific guard requires the existing committed build recipe to be exactly `cd astro-site-template && npm install --omit=dev && cd .. && next build`. Local verification executes only Next frontend compilation. The nested Astro installer and all lifecycle scripts stay outside verification. Any future recipe change requires review. Astro template runtime dependencies, when needed, require a separate locked setup. The production build recipe remains unchanged.

The Windows source projection materializes committed Git blobs in bounded 8 MiB batches, streams larger individual assets with a 512 MiB per-file limit, and hashes files in 64 KiB chunks. The original exact-source proof and deployment-recipe guard remain required; no nested installer or deployment runs during verification.

`__tests__/lib/builtPageEscaping.test.ts` builds a real page with the template's own Astro. It is reported as skipped until those dependencies are installed. Run `npm ci --omit=dev` in `astro-site-template`, then `npx jest builtPageEscaping`, before pushing a change to the template's dependencies, `build-worker.mjs` or `lib/astro-builder.ts`.

## Preview freshness portability

The creator-page preview fingerprints logical `node_modules/<package>/<file>` input names, so plain and linked installations on different drives produce the same marker. Source/dependency bytes and the bundler version remain part of the hash; duplicate logical package inputs fail rather than silently sharing an identity. The generator itself remains a fingerprinted input. Real source or asset changes still require reviewed regeneration with `npm run mobile:preview:build`; never refresh the artifact merely to bypass a failure.

## Mobile bundle portability

The mobile helper pins the existing root and app preview/bundle recipes and rejects implicit pre/post lifecycle additions before running npm. On Windows when the mobile app and installed dependencies are on different drives, it reuses the exact committed-source projection on the dependency drive. Both root and app dependency/bin views are preserved, workspace aliases point at the projected current source, and the app keeps its own React context. No ignored environment files or stale generated inputs are copied; this repository's required Convex and preview modules are tracked.

The helper runs the normal `npm run mobile:bundle` command, so strict preview freshness still runs before Android and then iOS, with ordinary failure stopping the chain. Credential scrubbing, disabled dotenv/telemetry and controlled placeholder public URLs keep verification separate from live services. Source hashes and the original clean HEAD are verified after the build, a proof is recorded and only the fresh owned projection is removed. Local exports contain verification configuration; do not publish them as releases. Existing release/native validation remains separate.

The mobile helper keeps the default isolated source cache outside enclosing package/lock/Git workspaces, every `node_modules` path and the original checkout. The Next helper alone uses a cache under this repository's physical dependency installation, because Turbopack must share a filesystem root with linked packages. Its installed root manifest and npm lock must match the exact committed blobs, allowing physical CRLF versus LF only; unrelated ancestor workspaces and external dependency targets outside that per-repository root fail. Next still builds the exact nested projected application, and known workspace aliases bind its tracked source instead of stale installed sources. Installation metadata and source hashes are verified after the build and recorded in the proof. Bounded blob materialization and unlink-first owned cleanup remain required. This changes no compiler, production configuration, build/type checks or heap settings.

Metro also indexes physical root/app dependency folders when linked targets are outside its existing file-map coverage. Already covered normal installations retain their watch folders. The upstream resolver, native React origin and NativeWind configuration remain unchanged; the small helper lives inside the mobile app for native builds as well.

Metro's existing cache version is extended with the resolved application source-root identity. Router transforms embed that location, so a fresh projection must not reuse a transform referring to a deleted projection. The same source root still uses ordinary caching; verification does not delete the shared cache or change the export recipes.

Successful export commands must also produce the real application on both Android and iOS. The verifier checks bounded platform metadata, contained regular bundle/assets and font files, then streams both bundles for reviewed photo-route, creator-preview and font anchors present in the current source. It handles UTF-8 and Hermes UTF-16LE strings, including chunk boundaries, and records bundle/source hashes in the proof. An empty router export fails even if Expo exits successfully. Intentional changes to those anchors require reviewing the identity contract alongside the actual exported app; keep the empty-router rejection intact.
