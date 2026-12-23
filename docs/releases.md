# Releasing the experimental driver

The first release is **0.1.0**. The driver stays on 0.x while ApkSim is
experimental. Use a Conventional Commit title for each squash merge.

| Commit example | Next version from 0.1.0 |
| --- | --- |
| `feat: add a locator` | 0.2.0 |
| `fix(session)!: remove a capability` | 0.2.0 |
| Any type with a `BREAKING CHANGE:` footer | 0.2.0 |
| `fix:`, `perf:`, `revert:`, `refactor:` or `chore:` | 0.1.1 |
| `docs:`, `test:` or `ci:` alone | No release |

The highest applicable increment wins. Describe the migration in the
breaking change footer so users can find it in the changelog.

## Prerequisites

Before merging the workflow, publish 0.1.0 manually and push the `v0.1.0`
tag on the exact published commit on `main`. The workflow checks this tag
before installing dependencies to avoid starting at 1.0.0.

Configure npm trusted publishing for `@appium/apksim-driver` from
`appium/appium-apksim-driver` using the workflow filename `publish.js.yml`.
Allow GitHub Actions to push release commits and tags. Publishing is automatic
on `main`. If approval is required, configure a protected GitHub environment
on the `publish` job and specify the same environment in npm.

## Subsequent releases

The [Release workflow](../.github/workflows/publish.js.yml) runs on pushes
to `main`. To preview changes, run **Release** on **main** in GitHub Actions
with **dry_run** selected.

After tests pass, semantic-release updates `package.json` and `CHANGELOG.md`,
creates a tag and publishes a GitHub release. Only the separate `publish`
job has OIDC access. It uses the tagged commit, tested build and lockfile
from the same run. Appium's bundle action leaves `sharp` unbundled for
the consumer's platform.

## Recovering a failed npm publish

Check `npm view @appium/apksim-driver@<version> version` first. If npm
already lists the version, do not retry. If it is missing, fix the cause
and choose **Re-run failed jobs** on the original run to reuse its build.

If the artifact has expired and `main` still declares that version, run
**Release** on **main** with **retry_publish** selected and **dry_run**
cleared. This checks out the matching tag, installs dependencies again,
runs tests and publishes without creating a new commit, tag or release.
