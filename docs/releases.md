# Releasing the experimental driver

The first release is **0.1.0**. The driver stays on 0.x while ApkSim is
experimental. Use a Conventional Commit title for each squash merge.

| Commit example | Next version from 0.1.0 |
| --- | --- |
| `feat: add a locator` | 0.2.0 |
| `fix(session)!: remove a capability` | 0.2.0 |
| Any type with a `BREAKING CHANGE:` footer | 0.2.0 |
| `fix:`, `perf:`, `revert:` or `chore:` | 0.1.1 |
| `docs:`, `test:` or `ci:` alone | No release |

The highest applicable increment wins. Describe the migration in the
breaking change footer so users can find it in the changelog.

## Initial release

1. From a clean checkout of the intended `main` commit, verify that
   `package.json` specifies `0.1.0`. Run `npm install`, `npm test` and
   `npm pack --dry-run`. Publish the initial package as an authorized npm
   maintainer using `npm publish`.
2. Configure npm trusted publishing for `@appium/apksim-driver` from
   `appium/appium-apksim-driver` using the workflow filename `publish.js.yml`.
   Allow GitHub Actions to push release commits and tags.
3. Tag the exact published commit with `git tag v0.1.0` and run
   `git push origin v0.1.0`. If 0.1.0 is already published, verify the
   tag points to that commit before enabling automatic releases.

## Subsequent releases

The [Release workflow](../.github/workflows/publish.js.yml) runs on pushes
to `main`. It skips publishing until `v0.1.0` is in the branch history.
To preview pending changes, run **Release** on **main** in GitHub Actions
with **dry_run** selected.

After tests pass, semantic-release updates `package.json` and `CHANGELOG.md`,
creates a tag and publishes a GitHub release. Appium's bundle action then
publishes to npm, leaving `sharp` for the consumer's platform. If that step
fails, check npm and the Git tag before retrying. The tag may already exist,
so rerunning semantic-release can report no new changes.
