# Release workflows

Shared GitHub Actions workflows that build, approve, tag and publish releases for AbyssinianSystems projects and RustyTavern.

**Not in use yet.** Only a [test project](https://github.com/AbyssinianSystems/fantastic-rotary-phone) calls these.

| Workflow | What it does |
|---|---|
| `start.yml` | Checks who started it, the approval setup and that CI passed. Works out the version and commits it to `refs/cut/<run id>` |
| `build.yml` | Tests, builds, packs and checks that commit on each system |
| `build-parts.yml` | The same with the tests and each part of the archive in jobs of their own, side by side. Used instead of `build.yml` |
| `finish.yml` | Checks the files, waits for the approval, then tags and publishes them |
| `merge-up.yml` | Brings release branches and released tags to `main` with a pull request |
| `ci.yml` | Tests this repository |

[check-project](check-project/action.yml) is an action for a project's own CI: it checks how the project uses all this.

## Set up a project

The project keeps:

- `.github/workflows/release.yml` and `merge-up.yml`, from [examples](examples). Both name the same full commit of this repository. Dependabot updates them together if its `github-actions` updates are in one group.
- A step in the CI job that is required, after the checkout. It fails when the files name different commits, or use something that is banned:

  ```yaml
  - uses: AbyssinianSystems/release-workflows/check-project@<the same commit> # v1.1.0
  ```
- `.github/release.json`, see below.
- `scripts/package.sh TAG`: builds and packs. The last line it prints is the archive, a `.zip` or `.tar.gz`.
- `scripts/check-archive.sh ARCHIVE VERSION FOLDER`: tests the archive, already unpacked in `FOLDER`.
- `scripts/build-part.sh PART FOLDER`: only for `build-parts.yml`. Builds one of the names in its `parts` input into `FOLDER`. `scripts/package.sh` then gets the folder with all of them in `PARTS`, and builds none itself. The names come from `main` and the script from the released commit, so adding or renaming a part stops patches of versions whose script does not know it.
- `scripts/setup-build.sh`: installs system packages. Optional.
- `rust-toolchain.toml`, with a pinned version.
- `CHANGELOG.md` with a `## [Unreleased]` section. What is written there goes first in the next version's section. The entries from the pull request titles follow, by type and then by scope. A fix that the last release already shipped as a cherry-pick is left out, as long as both commits have the same title. Of a merge commit only the title and a `BREAKING CHANGE:` paragraph are read.

A `.releaserc` file is not needed: the settings are in `scripts/plan.mjs`.

On GitHub it needs:

- An environment named `release` with a required reviewer, no bypass for administrators, and only the branch `main`.
- The release app with write access to contents, issues, pull requests and workflows, trust policies for the project's `release.yml` (event `workflow_dispatch`) and `merge-up.yml` (event `workflow_run`) on `main`, and its client id in the variable `RELEASE_APP_CLIENT_ID`.
- The rulesets in [rulesets](rulesets), applied by hand. They hold the AbyssinianSystems app's id, 6372144. RustyTavern has its own app.
- A label named `merge-up`, and auto-merge and merge commits turned on.
- The tag `v0.0.0` on the commit its first release starts from.

### release.json

Always read from `main`.

| Key | |
|---|---|
| `title` | The project's name in the release's title |
| `checks` | The CI checks that must have passed on the branch |
| `files` | The archives a release ships, with `{tag}` for the tag. Each gets a `.sha256` file |
| `cargo` | The folders of the Cargo workspaces that carry the version. The first one leads |
| `npm` | The folders of npm packages that carry it too. Optional |
| `reviewPaths` | More files to point out before the approval, beyond `.github`, `scripts` and the Cargo files. Optional |
| `approvalNote` | A reminder on the run's page. Optional |
| `mergeUpNote` | A sentence for the merge-up pull request. Optional |

### Release branches

| Branch | Made from | Releases |
|---|---|---|
| `release/X.Y` | `main` | X.Y.0 |
| `release/X.Y.Z` | the last tag, always `vX.Y.(Z-1)` | that one patch, fixes only |

A patch gets a new branch each time, so no branch has to be deleted or moved first:

```sh
git push origin 'v0.5.0^{commit}:refs/heads/release/0.5.1'
```

Or open the tag on GitHub, type `release/0.5.1` in the branch menu and create it from there. Only the organization's owner can, because of the lock.

- The branch and its tag reach `main` through `merge-up/X.Y`, like the rest of that version. If a newer `release/X.Y` is open, they go there first.
- `release/X.Y` made again from the tag still releases a patch too.
- A project's CI has to run on pushes to `release/[0-9]*`. That pattern, also in the rulesets, covers both kinds.

### Steps of its own

A job that must pass before the approval, such as a container image, goes between `start` and `finish`, and `finish` names it in `needs`. A job for after publishing needs `finish` and `if: inputs.mode == 'release'`.

## Rules

- Only Rihoj merges here, and releases of this repository are tags only Rihoj creates.
- No secrets, no environment and no release app in this repository.
- `pull_request_target` is banned, and so is `cache-mode: write`. The `check-project` action and `start.yml` refuse a project that uses either.
- Jobs that can write never run code from a project.

## Work on it

`npm ci --ignore-scripts && npm test` needs Node 26.13 or newer.

## License

GPL-3.0-or-later. See [LICENSE](LICENSE).
