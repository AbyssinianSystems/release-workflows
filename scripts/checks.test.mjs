// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { fileProblems, sums } from "./check-files.mjs";
import { projectProblems } from "./check-project.mjs";
import { runProblems } from "./check-run.mjs";
import { configProblems, expectedFiles } from "./config.mjs";

const here = (name) => fileURLToPath(new URL(name, import.meta.url));
const example = JSON.parse(readFileSync(here("../examples/release.json"), "utf8"));
const temp = (t) => {
  const dir = mkdtempSync(join(tmpdir(), "release-checks-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

test("the settings file is checked", () => {
  assert.deepEqual(configProblems(example), []);
  assert.match(configProblems({}).join(), /`title` is missing.*`checks` is missing.*`files` is missing.*`cargo` is missing/);
  assert.match(configProblems({ ...example, chekcs: [] }).join(), /`chekcs` is not a setting/);
  // An empty list would let a release go out without CI.
  assert.match(configProblems({ ...example, checks: [] }).join(), /`checks` must be/);
  // `title` becomes a line of a job's output.
  assert.match(configProblems({ ...example, title: "a\nsums=1" }).join(), /`title` must be/);
  for (const folder of ["../x", "/etc", "a/../../b", "C:x", "a\\b"]) assert.match(configProblems({ ...example, cargo: [folder] }).join(), /`cargo` must be/, folder);
  for (const file of ["app.zip", "a/{tag}.zip", "{tag} $(x)"]) assert.match(configProblems({ ...example, files: [file] }).join(), /`files` must be/, file);
  assert.equal(configProblems([]).length, 1);
});

test("a release ships what the settings list, and nothing else", () => {
  const config = { files: ["app-{tag}.zip"] };
  assert.deepEqual(expectedFiles(config, "v0.2.0"), ["app-v0.2.0.zip", "app-v0.2.0.zip.sha256"]);
  assert.deepEqual(fileProblems(config, "v0.2.0", ["app-v0.2.0.zip", "app-v0.2.0.zip.sha256"]), []);
  assert.deepEqual(fileProblems(config, "v0.2.0", ["app-v0.2.0.zip", "other"]), [
    "app-v0.2.0.zip.sha256 was not built.",
    "other is not a file that .github/release.json lists.",
  ]);
});

test("the checksums are checked, and publish works them out the same way", { skip: process.platform !== "linux" }, (t) => {
  const dir = temp(t);
  for (const name of ["B.zip", "a.zip"]) {
    writeFileSync(join(dir, name), name);
    writeFileSync(join(dir, `${name}.sha256`), execFileSync("sha256sum", [name], { cwd: dir }));
  }
  const shell = execFileSync("bash", ["-c", "sha256sum -- *"], { cwd: dir, env: { ...process.env, LC_ALL: "C" }, encoding: "utf8" });
  assert.equal(sums(dir), shell);
  writeFileSync(join(dir, "a.zip"), "changed");
  assert.throws(() => sums(dir), /a\.zip\.sha256 does not fit a\.zip/);
});

test("a run with a skipped, failed, missing or unfinished job is refused", () => {
  const job = (name, conclusion = "success", status = "completed") => ({ name, status, conclusion });
  const passed = [job("start / plan"), job("start / cut"), job("build / build (ubuntu-24.04)"), job("finish / ready", null, "in_progress")];
  assert.deepEqual(runProblems(passed), []);
  assert.match(runProblems([...passed, job("image (linux/amd64)", "skipped")]).join(), /image \(linux\/amd64\)` did not pass \(skipped\)/);
  assert.match(runProblems([...passed, job("e2e", "failure")]).join(), /did not pass \(failure\)/);
  assert.match(runProblems([...passed, job("e2e", null, "in_progress")]).join(), /`e2e` is still running/);
  assert.match(runProblems(passed.filter(({ name }) => !name.startsWith("build"))).join(), /The job `build` did not run/);
});

test("a project that mixes commits or opens its cache is refused", () => {
  const [a, b] = ["a".repeat(40), "b".repeat(40)];
  const uses = (ref) => `jobs:\n  x:\n    uses: AbyssinianSystems/release-workflows/.github/workflows/start.yml@${ref} # v1.0.0\n`;
  assert.deepEqual(projectProblems({ "release.yml": uses(a), "merge-up.yml": uses(a) }, a), []);
  assert.match(projectProblems({ "release.yml": uses(a), "merge-up.yml": uses(b) }, a).join(), /merge-up\.yml uses release-workflows at b+/);
  assert.match(projectProblems({ "release.yml": uses("main") }, a).join(), /at main/);
  assert.match(projectProblems({ "x.yml": "on:\n  pull_request_target:\n" }, a).join(), /banned/);
  assert.deepEqual(projectProblems({ "x.yml": "# never pull_request_target\ncache-mode: read\n" }, a), []);
  for (const mode of ["write", "write-only", '"write"']) assert.match(projectProblems({ "x.yml": `  cache-mode: ${mode}\n` }, a).join(), /cache-mode/, mode);
});

test("in a project's CI the files have to agree, and problems fail it", (t) => {
  const [a, b] = ["a".repeat(40), "b".repeat(40)];
  const uses = (what, ref) => `uses: AbyssinianSystems/release-workflows/${what}@${ref} # v1.1.0\n`;
  const release = uses(".github/workflows/start.yml", a);
  assert.deepEqual(projectProblems({ "release.yml": release, "ci.yml": `      - ${uses("check-project", a)}` }), []);
  assert.match(projectProblems({ "ci.yml": `      - ${uses("check-project", b)}`, "release.yml": release }).join(), /release\.yml uses release-workflows at a+, and another line at b+/);
  assert.match(projectProblems({ "ci.yml": uses("check-project", "v1.1.0"), "merge-up.yml": uses("check-project", "v1.1.0") }).join(), /ci\.yml .* not a full commit.*merge-up\.yml .* not a full commit/);
  assert.match(projectProblems({ "ci.yml": "on: push\n" }).join(), /No workflow uses/);

  const dir = temp(t);
  const run = (...args) => spawnSync(process.execPath, [here("check-project.mjs"), dir, ...args], { encoding: "utf8" });
  assert.equal(run().status, 1, "nothing is checked out");
  mkdirSync(join(dir, ".github/workflows"), { recursive: true });
  const write = (text) => writeFileSync(join(dir, ".github/workflows/release.yml"), text);
  write(release);
  assert.deepEqual([run().status, run().stdout], [0, "ok\n"]);
  write(`${release}cache-mode: write\n`);
  assert.equal(run().status, 1);
  assert.match(run().stdout, /^::error::release\.yml sets `cache-mode`/);
  // Before a release, problems stop only the release itself.
  assert.deepEqual([run(a, "dry-run").status, run(a, "release").status], [0, 1]);
});

test("a program that needs a newer glibc is refused", { skip: process.platform !== "linux" }, (t) => {
  const dir = temp(t);
  const check = (limit) => spawnSync("bash", [here("check-glibc.sh"), dir, limit], { encoding: "utf8" });
  assert.match(check("2.39").stdout, /No Linux program/);
  mkdirSync(join(dir, "app"));
  copyFileSync("/bin/ls", join(dir, "app/ls"));
  writeFileSync(join(dir, "app/README"), "text");
  assert.equal(check("2.99").status, 0);
  const old = check("2.2");
  assert.equal(old.status, 1);
  assert.match(old.stdout, /app\/ls needs glibc 2\.\d+, and the limit is 2\.2/);
  assert.equal(check("2.39; x").status, 1);
});

test("a project is fetched with either kind of hash, and no credentials stay", { skip: process.platform === "win32" }, (t) => {
  for (const format of ["sha1", "sha256"]) {
    const dir = temp(t);
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(GIT_|GITHUB_)/.test(k)));
    const git = (cwd, ...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args], { cwd, env, encoding: "utf8" }).trim();
    git(dir, "init", "-q", "-b", "main", `--object-format=${format}`, "origin");
    const origin = join(dir, "origin");
    // As on GitHub, any commit can be asked for.
    git(origin, "config", "uploadpack.allowAnySHA1InWant", "true");
    git(origin, "commit", "-q", "--allow-empty", "-m", "a");
    git(origin, "tag", "v0.1.0");
    git(origin, "branch", "release/0.2");
    const sha = git(origin, "rev-parse", "HEAD");
    const fetch = (...args) => spawnSync("bash", [here("fetch.sh"), ...args], {
      cwd: dir, encoding: "utf8", env: { ...env, FETCH_URL: `file://${origin}`, TOKEN: "secret-token", GITHUB_REPOSITORY: "o/r", GITHUB_SHA: sha },
    });
    for (const args of [["commit", sha, "one"], ["history", "all"]]) {
      const { status, stderr } = fetch(...args);
      assert.equal(status, 0, stderr);
      assert.equal(git(join(dir, args.at(-1)), "rev-parse", "HEAD"), sha);
    }
    assert.equal(git(join(dir, "all"), "rev-parse", "origin/release/0.2", "v0.1.0"), `${sha}\n${sha}`);
    assert.equal(git(join(dir, "all"), "remote"), "");
    assert.doesNotMatch(readdirSync(join(dir, "all/.git")).filter((n) => n === "config").map((n) => readFileSync(join(dir, "all/.git", n), "utf8")).join(), /secret-token/);
    assert.equal(fetch("commit", "--upload-pack=x", "two").status, 1);
  }
});
