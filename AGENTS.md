# Agent instructions — Tendso-Web-App

## Local checks and GitHub Actions cost policy

Before pushing, run affected local checks from [.ci/README.md](.ci/README.md),
fix failures locally, and record commands, results and the tested commit in the PR.
Keep PRs draft while iterating; batch fixes into a tested push before marking ready.
Never push empty commits or repeatedly rerun Actions to repair a local failure.

Run `node .ci/install-hooks.mjs` once per checkout (Node 20+ and Git required).
The local hook checks approved workflows and runs every application check in
`.ci/local-ci.json` before a branch push. Run `node .ci/verify-local.mjs` after
committing, keep the exact pushed HEAD clean, and fix failures without bypassing
the hook. Additional checks required by a changed area remain a contributor duty. Do not add automatic workflows, expand a matrix or change triggers
without an explicit owner request. Review `.ci/workflows.json` changes deliberately;
never refresh it blindly to silence a failure. Preserve release/deployment checks.

The reviewed lint baseline records existing debt only. Do not refresh it to accept
new findings or disable lint rules. Fix new errors locally and remove a stale
allowance only after its source error is fixed. The original strict lint command
remains available; report the baseline counts and actual checks honestly.
