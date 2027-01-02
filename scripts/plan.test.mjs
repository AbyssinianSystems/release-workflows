// SPDX-License-Identifier: GPL-3.0-or-later
// Runs plan.mjs and cut.mjs one after the other, with the real semantic-release
// and a stand-in for `gh`.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const skip = process.platform === "win32" && "the stand-in for gh is a script";

/** Releases `branch`, made from v0.1.0 with `commits` on it. */
function release(t, { commits, branch = "release/0.2", mode = "release", format = "sha1", from = "0.1.0", files = {}, history }) {
  const dir = mkdtempSync(join(tmpdir(), "release-plan-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const [tree, origin, bin, plan] = ["tree", "origin.git", "bin", "plan"].map((name) => join(dir, name));
  mkdirSync(bin);
  writeFileSync(join(bin, "gh"), `#!/bin/sh\necho '{"body":"Closes #40","user":{"login":"Rihoj"}}'\n`, { mode: 0o755 });
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(GIT_|GITHUB_|CI$)/.test(k)));
  for (const who of ["AUTHOR", "COMMITTER"]) Object.assign(env, { [`GIT_${who}_NAME`]: "t", [`GIT_${who}_EMAIL`]: "t@example.com" });
  Object.assign(env, {
    PATH: `${bin}${delimiter}${env.PATH}`, GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "commit.gpgsign", GIT_CONFIG_VALUE_0: "false",
    GITHUB_ACTIONS: "true", GITHUB_REPOSITORY: "o/r", GITHUB_RUN_ID: "1", PUSH_URL: origin, GITHUB_OUTPUT: join(dir, "output"),
    GITHUB_EVENT_NAME: "workflow_dispatch", GITHUB_REF: "refs/heads/main",
  });
  const git = (...args) => execFileSync("git", args, { cwd: tree, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  for (const args of [["--bare", origin], [tree]]) execFileSync("git", ["init", "-q", "-b", "main", `--object-format=${format}`, ...args], { env });
  mkdirSync(join(tree, ".github"));
  const write = (name, text) => writeFileSync(join(tree, name), text);
  write(".github/release.json", JSON.stringify({ title: "App", checks: ["c"], cargo: ["."], files: ["app-{tag}.zip"] }));
  write("Cargo.toml", `[workspace.package]\nversion = "${from}"\n`);
  write("Cargo.lock", `[[package]]\nname = "app"\nversion = "${from}"\n`);
  write("CHANGELOG.md", "# Changelog\n\n## [Unreleased]\n\nBack up first.\n");
  for (const [name, text] of Object.entries(files)) write(name, text);
  git("add", ".");
  git("commit", "-q", "-m", `chore(release): ${from}`);
  git("tag", `v${from}`);
  git("checkout", "-q", "-B", branch);
  for (const message of commits ?? []) git("commit", "-q", "--allow-empty", "-m", message);
  history?.(git, write);
  const run = (name, ...args) => {
    const { status, stdout, stderr } = spawnSync(process.execPath, [fileURLToPath(new URL(name, import.meta.url)), tree, tree, branch, mode, ...args], { env, encoding: "utf8" });
    return { status, out: stdout + stderr };
  };
  const planned = run("plan.mjs", plan);
  if (planned.status || !existsSync(plan)) return { planned };
  return { planned, notes: readFileSync(join(plan, "notes.md"), "utf8"), cut: run("cut.mjs", plan), git, show: (name) => git("show", `HEAD:${name}`), origin };
}

test("a feature makes the next minor version, with its notes in the changelog", { skip }, (t) => {
  for (const format of ["sha1", "sha256"]) {
    const { planned, notes, cut, git, show, origin } = release(t, { commits: ["feat: a (#2)", "fix: b (#3)"], format });
    assert.equal(planned.status, 0, planned.out);
    assert.match(planned.out, /Issues named by its pull requests: #40/);
    assert.match(notes, /### Features[^]*\* a .*https:\/\/github\.com\/o\/r\/[^]*### Bug Fixes[^]*\* b/);
    assert.equal(cut.status, 0, cut.out);
    assert.match(show("CHANGELOG.md"), /## \[Unreleased\]\n\n## \[0\.2\.0\] - [\d-]+\n\nBack up first\.\n\n### Features/);
    assert.match(show("Cargo.toml"), /version = "0\.2\.0"/);
    assert.equal(git("ls-remote", origin), `${git("rev-parse", "HEAD")}\trefs/cut/1`, "nothing else is pushed");
    assert.equal(git("tag", "--list"), "v0.1.0", "nothing is tagged");
  }
});

test("the notes group entries by scope under each type", { skip }, (t) => {
  const { planned, notes, show } = release(t, {
    commits: [
      "feat(world-info): search (#2)", "feat(memory): books (#3)", "feat: no scope (#4)", "feat(Memory): arcs (#5)", "fix(ui): button (#6)",
      "feat(api)!: drop v1 (#7)", "fix!: new folder (#8)\n\nBREAKING CHANGE: move your data", "docs(memory): not listed (#9)",
    ],
  });
  assert.equal(planned.status, 0, planned.out);
  const expected = `### ⚠ BREAKING CHANGES

* move your data

#### API

* drop v1 (#7)

### Features

* no scope (#4)

#### API

* drop v1 (#7)

#### Memory

* arcs (#5)
* books (#3)

#### World info

* search (#2)

### Bug Fixes

* new folder (#8)

#### UI

* button (#6)
`;
  // Without the links, which the test above covers.
  const plain = (text) => text.replace(/ \(\[[0-9a-f]{7}\]\([^)]*\)\)/g, "").replace(/\[(#\d+)\]\([^)]*\)/g, "$1");
  assert.equal(plain(notes).replace(/^## .*\n\n/, ""), expected);
  assert.ok(plain(show("CHANGELOG.md")).endsWith(`Back up first.\n\n${expected.trim()}`), "the changelog has the same text");
});

test("what the last release shipped as a copy is not listed again", { skip }, (t) => {
  const { planned, notes } = release(t, {
    history(git, write) {
      const commit = (message) => git("commit", "-q", "--allow-empty", "-m", message);
      commit("fix(ui): copied (#2)");
      commit("fix(ui): copied under another number (#3)");
      commit("fix(ui): copied and taken back (#4)");
      commit("feat: new (#5)");
      git("checkout", "-q", "-b", "release/0.1.1", "v0.1.0");
      commit("fix(ui): copied (#2)");
      commit("fix(ui): copied under another number (#3) (#6)");
      commit("fix(ui): copied and taken back (#4)");
      commit(`revert: copied and taken back (#7)\n\nThis reverts commit ${git("rev-parse", "HEAD")}.`);
      write("Cargo.toml", '[workspace.package]\nversion = "0.1.1"\n');
      write("Cargo.lock", '[[package]]\nname = "app"\nversion = "0.1.1"\n');
      git("commit", "-q", "-a", "-m", "chore(release): 0.1.1");
      git("tag", "v0.1.1");
      git("checkout", "-q", "release/0.2");
      git("merge", "-q", "--no-ff", "-m", "chore: merge 0.1 into main (#8)", "v0.1.1");
      commit("fix(ui): copied (#9)");
    },
  });
  assert.equal(planned.status, 0, planned.out);
  const entries = [...notes.matchAll(/^\* (.*?) \(\[(#\d+)\]/gm)].map(([, text, number]) => `${text} ${number}`);
  // #9 came after the release, so it is a second fix with the same title.
  assert.deepEqual(entries, ["new #5", "copied #9", "copied and taken back #4"]);
});

test("numbers in the text of a merge commit are not listed, and what it breaks is", { skip }, (t) => {
  const { planned, notes } = release(t, {
    history(git) {
      git("checkout", "-q", "-b", "work");
      git("commit", "-q", "--allow-empty", "-m", "feat: one (#2)");
      git("checkout", "-q", "release/0.2");
      const text = "| one | #2 | Closes #40 |\n\nLeft out: the fixes (#41, #42).\n\nBREAKING CHANGE: move your data\nfirst\n\nNot tested: #43";
      git("merge", "-q", "--no-ff", "-m", `feat: bring some (#3)\n\n${text}`, "work");
    },
  });
  assert.equal(planned.status, 0, planned.out);
  assert.match(notes, /BREAKING CHANGES\n\n\* move your data\nfirst\n\n### Features/);
  assert.match(notes, /\* bring some .*#3/);
  assert.doesNotMatch(notes, /#4\d/);
});

test("a breaking change stays below 1.0, and counts as major after it", { skip }, (t) => {
  const before = release(t, { commits: ["feat!: a (#2)"] });
  assert.match(before.planned.out, /v0\.2\.0 from/);
  const after = release(t, { commits: ["feat!: a (#2)"], from: "1.4.0", branch: "release/2.0" });
  assert.match(after.planned.out, /v2\.0\.0 from/);
});

test("a version of another branch is refused, and so is nothing to release", { skip }, (t) => {
  const patch = release(t, { commits: ["fix: a (#2)"] });
  assert.equal(patch.planned.status, 1);
  assert.match(patch.planned.out, /make this v0\.1\.1, which does not belong to release\/0\.2/);
  const nothing = release(t, { commits: ["docs: a (#2)"] });
  assert.equal(nothing.planned.status, 1);
  assert.match(nothing.planned.out, /Nothing to release/);
});

test("a patch branch makes its own patch from fixes, and nothing else", { skip }, (t) => {
  const { planned, cut, show } = release(t, { commits: ["fix: a (#2)"], branch: "release/0.1.1" });
  assert.equal(planned.status, 0, planned.out);
  assert.equal(cut.status, 0, cut.out);
  assert.match(show("Cargo.toml"), /version = "0\.1\.1"/);
  const feature = release(t, { commits: ["feat: a (#2)"], branch: "release/0.1.1" });
  assert.equal(feature.planned.status, 1);
  assert.match(feature.planned.out, /make this v0\.2\.0, which does not belong to release\/0\.1\.1/);
  const skipped = release(t, { commits: ["fix: a (#2)"], branch: "release/0.1.2" });
  assert.equal(skipped.planned.status, 1);
  assert.match(skipped.planned.out, /next patch comes from release\/0\.1\.1/);
});

test("a dry run on main goes on with the next patch number", { skip }, (t) => {
  const { planned, cut, show } = release(t, { commits: ["docs: a (#2)"], branch: "main", mode: "dry-run" });
  assert.equal(planned.status, 0, planned.out);
  assert.equal(cut.status, 0, cut.out);
  assert.match(show("Cargo.toml"), /version = "0\.1\.1"/);
});

test("the branch's own config does not change the version", { skip }, (t) => {
  const own = JSON.stringify({ tagFormat: "x${version}", branches: ["other"], plugins: [["@semantic-release/commit-analyzer", { releaseRules: [{ type: "feat", release: "major" }] }]] });
  const { planned } = release(t, { commits: ["feat: a (#2)"], files: { ".releaserc.json": own } });
  assert.match(planned.out, /v0\.2\.0 from/);
});
