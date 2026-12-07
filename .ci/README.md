# Local verification and Actions costs

Run affected checks after the final edit, before pushing. Install documented
dependencies first. Never substitute production mutations or deployments for tests.

## Repository checks

- `npm run check:templates`
- `npm run typecheck`
- `npm test`
- `npm run lint`
- `npm run mobile:typecheck`
- `npm run mobile:test -- --runInBand`
- `npm run mobile:bundle`

Choose checks covering every affected area; docs-only edits can use diff/link
checks. Record exact commands, results, tested commit and missing platform or
environment coverage in the PR. Keep PRs draft while iterating, batch fixes,
then push the tested commit and mark ready. Verify later commits the same way.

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
their behavior. This guard does not run app tests, install dependencies, deploy,
start workflows or use GitHub credentials.

## Install the local hook

With Node 20+ and Git, run once per checkout:

```sh
node .ci/install-hooks.mjs
```

The installer changes only this repository and preserves existing custom hooks
and hook managers. If it finds one, integrate
`node .ci/check-workflows.mjs --pre-push` into its pre-push hook, preserving stdin
for the ref-update list and its existing behavior. No global Git settings change.
Hooks require installation in every contributor/agent checkout; they can be
bypassed and are not a server-side merge requirement.

## Verify the policy

```sh
node .ci/check-workflows.mjs
node --test .ci/check-workflows.test.mjs
```

The first command checks committed HEAD and its committed policy;
`--ref COMMIT` checks another commit. The hook checks every unique pushed branch
commit, even when a different branch is checked out. Tags, branch deletions and
empty updates skip the guard so release/cleanup operations keep working.
Commit the reviewed policy with workflow changes before pushing. Fixture tests
use disposable Git repositories and no hosted CI.
