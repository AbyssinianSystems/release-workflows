// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { autoMerge, closes, conflicts, failed, plan } from "./merge-up.mjs";

const SCRIPT = fileURLToPath(new URL("./merge-up.mjs", import.meta.url));
const skip = process.platform === "win32" && "the stand-in for gh is a script";

/** A stand-in for `gh`: it answers from state.json, writes there what it is told to change, and logs every call. */
const GH = `#!/usr/bin/env node
const fs = require("node:fs"), path = require("node:path");
const file = path.join(__dirname, "state.json");
const s = JSON.parse(fs.readFileSync(file, "utf8"));
const args = process.argv.slice(2);
const save = (value) => { fs.writeFileSync(file, JSON.stringify(s)); console.log(JSON.stringify(value ?? null)); };
if (args[1] === "graphql") {
  const id = args.find((arg) => arg.startsWith("id=")).slice(3);
  s.log.push(process.env.GH_TOKEN + " auto-merge " + id + " " + args.join(" ").match(/mergeMethod: (\\w+)/)[1]);
  if (s.refuse) { save(); console.error(s.refuse); process.exit(1); }
  s.pulls.find((p) => p.node_id === id).auto_merge = {};
  save();
} else if (args[1] === "-X") {
  const [, , method, url] = args, body = JSON.parse(fs.readFileSync(0, "utf8"));
  s.log.push(process.env.GH_TOKEN + " " + method + " " + url.replace("repos/o/r/", ""));
  const [, kind, number] = url.match(/^repos\\/o\\/r\\/(pulls|issues)(?:\\/(\\d+))?/);
  const list = s[kind];
  if (url.endsWith("/comments")) save();
  else if (url.endsWith("/merge")) { s.merged = { number: Number(number), ...body }; save(); }
  else if (method === "POST") { const made = { number: s.next, node_id: "PR_" + s.next++, state: "open", auto_merge: null, html_url: "u", ...body }; list.push(made); save(made); }
  else { const one = list.find((x) => x.number === Number(number)); Object.assign(one, body); save(one); }
} else {
  const url = args[1].replace("repos/o/r/", "");
  let m;
  if ((m = url.match(/^pulls\\?state=open&base=(.*)&head=o:(.*)$/))) save(s.pulls.filter((p) => p.state === "open" && p.base === m[1] && p.head === m[2]));
  else if ((m = url.match(/^pulls\\/(\\d+)$/))) save({ body: s.bodies[m[1]] ?? s.pulls.find((p) => p.number === Number(m[1]))?.body ?? null });
  else if (url.startsWith("issues?")) save(s.issues.filter((i) => i.state === "open"));
  else if (url.includes("/check-suites?")) save({ check_suites: s.suites });
  else if (url.startsWith("commits/")) save({ check_runs: s.checks });
  else process.exit(9);
}
`;

/** A remote with main, tagged v0.4.0, and a clone. */
function repo(t) {
  const dir = mkdtempSync(join(tmpdir(), "release-up-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  // A git hook runs this suite with GIT_DIR set to the real repository.
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(GIT_|GITHUB_)/.test(k)));
  for (const who of ["AUTHOR", "COMMITTER"]) Object.assign(env, { [`GIT_${who}_NAME`]: "t", [`GIT_${who}_EMAIL`]: "t@example.com" });
  Object.assign(env, { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "commit.gpgsign", GIT_CONFIG_VALUE_0: "false" });
  const [remote, root, bin] = ["remote", "work", "bin"].map((name) => join(dir, name));
  mkdirSync(bin);
  execFileSync("git", ["init", "-q", "--bare", "-b", "main", remote], { env });
  execFileSync("git", ["init", "-q", "-b", "main", root], { env });
  const git = (...args) => execFileSync("git", args, { cwd: root, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  git("remote", "add", "origin", remote);
  /** Commits on `branch`, made from `from` if it is new, and pushes it. */
  const land = (branch, message, text, from = "origin/main") => {
    const exists = git("ls-remote", "origin", `refs/heads/${branch}`) !== "";
    git("checkout", "-q", "--detach", exists ? `origin/${branch}` : from);
    if (text !== undefined) writeFileSync(join(root, "a.txt"), text);
    git("add", ".");
    git("commit", "-q", "--allow-empty", "-m", message);
    git("push", "-q", "origin", `HEAD:refs/heads/${branch}`);
    git("fetch", "-q", "origin");
    return git("rev-parse", "HEAD");
  };
  writeFileSync(join(root, "a.txt"), "a\n");
  mkdirSync(join(root, ".github"));
  writeFileSync(join(root, ".github/release.json"), JSON.stringify({ title: "App", checks: ["c"], cargo: ["."], files: ["app-{tag}.zip"], mergeUpNote: "Migrations keep their numbers." }));
  git("add", ".");
  git("commit", "-q", "-m", "chore(release): 0.4.0");
  git("push", "-q", "origin", "HEAD:refs/heads/main");
  const tag = (name, ref) => (git("tag", name, ref), git("push", "-q", "origin", name));
  tag("v0.4.0", "HEAD");
  git("fetch", "-q", "origin");

  writeFileSync(join(bin, "gh"), GH, { mode: 0o755 });
  const file = join(bin, "state.json");
  const state = (change) => {
    const now = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : { next: 100, pulls: [], issues: [], bodies: {}, checks: [], log: [] };
    if (change) writeFileSync(file, JSON.stringify(Object.assign(now, change)));
    return now;
  };
  state({});
  const run = () => {
    state({ log: [] });
    git("fetch", "-q", "--prune", "origin");
    const { status, stdout, stderr } = spawnSync(process.execPath, [SCRIPT], {
      cwd: root,
      env: { ...env, PATH: `${bin}${delimiter}${env.PATH}`, PUSH_URL: remote, GITHUB_REPOSITORY: "o/r", GH_TOKEN: "own", APP_TOKEN: "app" },
      encoding: "utf8",
    });
    git("fetch", "-q", "--prune", "origin");
    return { status, out: stdout + stderr, ...state() };
  };
  const has = (ref, commit) => spawnSync("git", ["merge-base", "--is-ancestor", commit, ref], { cwd: root, env }).status === 0;
  /** What GitHub does when the pull request merges. */
  const merge = (head, target) => {
    git("checkout", "-q", "--detach", `origin/${target}`);
    const { number } = state().pulls.find((p) => p.head === head && p.state === "open");
    git("merge", "-q", "--no-ff", "-m", `Merge pull request #${number} from o/${head}`, `origin/${head}`);
    git("push", "-q", "origin", `HEAD:refs/heads/${target}`, `:refs/heads/${head}`);
    state({ pulls: state().pulls.map((p) => (p.head === head ? { ...p, state: "closed" } : p)) });
  };
  return { git, land, tag, state, run, has, merge, dir };
}

test("nothing to do when main has it all", { skip }, (t) => {
  const r = repo(t);
  r.git("push", "-q", "origin", "origin/main:refs/heads/release/0.5");
  const { status, log } = r.run();
  assert.equal(status, 0);
  assert.deepEqual(log, []);
});

test("a fix goes to main in one pull request that closes its issues and merges itself", { skip }, (t) => {
  const r = repo(t);
  const fix = r.land("release/0.5", "fix: a (#7)");
  r.land("main", "feat: next (#8)", "next\n");
  r.state({ bodies: { 7: "Closes #3\n\nfixes: #5" } });
  let now = r.run();
  assert.equal(now.status, 0, now.out);
  assert.equal(now.pulls.length, 1);
  assert.equal(now.pulls[0].title, "chore: merge 0.5 into main");
  assert.match(now.pulls[0].body, /into the release branch\. Migrations keep their numbers\.\n/);
  assert.match(now.pulls[0].body, /Closes #3\nCloses #5$/);
  assert.deepEqual(now.log, ["app POST pulls", "app auto-merge PR_100 MERGE"]);
  assert.deepEqual(now.issues, []);
  assert.ok(r.has("origin/merge-up/0.5", fix));
  // Again, with nothing new.
  assert.deepEqual(r.run().log, []);
  // A second fix joins the same pull request.
  const second = r.land("release/0.5", "fix: b (#9)");
  r.state({ bodies: { 7: "Closes #3\n\nfixes: #5", 9: "Closes #4" } });
  now = r.run();
  assert.equal(now.pulls.length, 1);
  assert.match(now.pulls[0].body, /Closes #3\nCloses #4\nCloses #5$/);
  assert.ok(r.has("origin/merge-up/0.5", second));
});

test("a conflict opens one issue, a resolution pushed there is kept, and the issue closes after the merge", { skip }, (t) => {
  const r = repo(t);
  r.land("release/0.5", "fix: a (#7)", "fixed\n");
  r.land("main", "feat: next (#8)", "next\n");
  let now = r.run();
  assert.equal(now.status, 0, now.out);
  assert.equal(now.issues.length, 1);
  assert.match(now.issues[0].body, /#100 conflicts with `main` in a\.txt/);
  assert.deepEqual(now.issues[0].labels, ["merge-up"]);
  assert.deepEqual(r.run().log, [], "said once");

  // Someone merges main into merge-up/0.5 and pushes.
  r.git("checkout", "-q", "--detach", "origin/merge-up/0.5");
  assert.throws(() => r.git("merge", "-q", "origin/main"));
  writeFileSync(join(r.dir, "work/a.txt"), "next, fixed\n");
  r.git("commit", "-qam", "chore: merge main");
  const resolved = r.git("rev-parse", "HEAD");
  r.git("push", "-q", "origin", "HEAD:refs/heads/merge-up/0.5");
  r.land("release/0.5", "fix: b (#9)");
  now = r.run();
  assert.equal(now.status, 0, now.out);
  assert.ok(r.has("origin/merge-up/0.5", resolved));
  assert.ok(r.has("origin/merge-up/0.5", "origin/release/0.5"));
  assert.equal(now.issues[0].state, "open");

  r.merge("merge-up/0.5", "main");
  now = r.run();
  assert.equal(now.issues[0].state, "closed");
  assert.ok(r.has("origin/main", "origin/release/0.5"));
});

test("a red pull request and a refused auto-merge are reported", { skip }, (t) => {
  const r = repo(t);
  r.land("release/0.5", "fix: a (#7)");
  r.state({ refuse: "refused", checks: [{ name: "check (ubuntu-24.04)", conclusion: "failure" }, { name: "conventions", conclusion: "success" }] });
  const { status, issues } = r.run();
  assert.equal(status, 0);
  assert.match(issues[0].body, /Auto-merge could not be turned on for #100/);
  assert.match(issues[0].body, /#100 has failed checks: check \(ubuntu-24\.04\)\./);
});

const CLEAN = "GraphQL: Pull request Pull request is in clean status (enablePullRequestAutoMerge)";
const suite = (head_branch, status, slug = "github-actions") => ({ head_branch, status, app: { slug } });

test("a pull request that is green already is merged, at the commit that was checked", { skip }, (t) => {
  const r = repo(t);
  const fix = r.land("release/0.5", "fix: a (#7)");
  r.state({ refuse: CLEAN, suites: [suite("release/0.5", "completed"), suite("merge-up/0.5", "completed")] });
  const { status, out, merged, issues } = r.run();
  assert.equal(status, 0, out);
  assert.deepEqual(merged, { number: 100, merge_method: "merge", sha: fix });
  assert.deepEqual(issues, []);
});

/** Runs autoMerge with what GitHub answers and which suites it lists, one of each per try. The last ones repeat. */
function attempt(answers, listed, tries) {
  const calls = { enable: 0, merge: 0, sleep: 0 };
  const at = (list, n) => list[Math.min(n, list.length - 1)];
  const result = autoMerge({
    enable: () => {
      const stderr = at(answers, calls.enable++);
      if (stderr) throw Object.assign(new Error("gh"), { stderr });
    },
    suites: () => at(listed, calls.enable - 1),
    merge: () => calls.merge++,
    sleep: () => calls.sleep++,
    tries,
  }, "merge-up/0.5");
  return { result, ...calls };
}

test("auto-merge waits for the pull request's own checks, and never merges on the release branch's", () => {
  const before = suite("release/0.5", "completed");
  const other = suite("refs/pull/100/head", "completed");
  const unstable = CLEAN.replace("clean", "unstable");
  assert.deepEqual(attempt([CLEAN, unstable, ""], [[before], [before, other]]), { result: true, enable: 3, merge: 0, sleep: 2 });
  // Some have started, or finished, and others have not.
  assert.deepEqual(attempt([CLEAN, ""], [[before, suite("merge-up/0.5", "completed"), suite("merge-up/0.5", "queued")]]), { result: true, enable: 2, merge: 0, sleep: 1 });
  // They never start.
  assert.deepEqual(attempt([CLEAN], [[before, suite("merge-up/0.5", "completed", "another-app")]], 3), { result: false, enable: 3, merge: 0, sleep: 2 });
  // Any other answer is not waited for.
  assert.deepEqual(attempt(["refused"], [[suite("merge-up/0.5", "completed")]]), { result: false, enable: 1, merge: 0, sleep: 0 });
});

test("a released tag is merged up, also when its branch is gone", { skip }, (t) => {
  const r = repo(t);
  r.land("release/0.5", "fix: a (#7)");
  r.git("checkout", "-q", "--detach", "origin/release/0.5");
  r.git("commit", "-q", "--allow-empty", "-m", "chore(release): 0.5.0");
  r.tag("v0.5.0", "HEAD");
  r.git("push", "-q", "origin", ":refs/heads/release/0.5");
  const { pulls } = r.run();
  assert.equal(pulls.length, 1);
  assert.match(pulls[0].body, /`v0\.5\.0`/);
  assert.ok(r.has("origin/merge-up/0.5", "v0.5.0"));
});

test("a patch goes through the next release branch, and from there to main", (t) => {
  const r = repo(t);
  r.git("push", "-q", "origin", "origin/main:refs/heads/release/0.5");
  r.land("release/0.4", "fix: urgent (#7)", undefined, "v0.4.0");
  assert.deepEqual(plan(r.git), [{ version: "0.4", target: "release/0.5", missing: ["refs/remotes/origin/release/0.4"] }]);
  r.git("checkout", "-q", "--detach", "origin/release/0.5");
  r.git("merge", "-q", "--no-ff", "-m", "Merge pull request", "origin/release/0.4");
  r.git("push", "-q", "origin", "HEAD:refs/heads/release/0.5");
  r.git("fetch", "-q", "origin");
  assert.deepEqual(plan(r.git), [{ version: "0.5", target: "main", missing: ["refs/remotes/origin/release/0.5"] }]);
});

test("a patch branch goes up as part of its version, next to the finished branch it came after", { skip }, (t) => {
  const r = repo(t);
  // release/0.4 stays where 0.4.0 was made. Nobody deletes it.
  r.git("push", "-q", "origin", "origin/main:refs/heads/release/0.4", "v0.4.0^{commit}:refs/heads/release/0.4.1");
  r.git("fetch", "-q", "origin");
  assert.deepEqual(plan(r.git), []);
  const fix = r.land("release/0.4.1", "fix: urgent (#7)", undefined, "v0.4.0");
  r.state({ bodies: { 7: "Closes #3" } });
  let now = r.run();
  assert.equal(now.status, 0, now.out);
  assert.equal(now.pulls.length, 1);
  assert.equal(now.pulls[0].head, "merge-up/0.4");
  assert.equal(now.pulls[0].title, "chore: merge 0.4 into main");
  assert.match(now.pulls[0].body, /`release\/0\.4\.1`[^]*Closes #3$/);
  assert.ok(r.has("origin/merge-up/0.4", fix));

  // The tag joins the same pull request, and one merge brings it all.
  r.git("checkout", "-q", "--detach", "origin/release/0.4.1");
  r.git("commit", "-q", "--allow-empty", "-m", "chore(release): 0.4.1");
  r.tag("v0.4.1", "HEAD");
  now = r.run();
  assert.equal(now.pulls.length, 1);
  assert.ok(r.has("origin/merge-up/0.4", "v0.4.1"));
  r.merge("merge-up/0.4", "main");
  assert.deepEqual(r.run().log, []);
});

test("a patch branch goes to the next version that is being finished, never to another patch branch", (t) => {
  const r = repo(t);
  r.git("push", "-q", "origin", "origin/main:refs/heads/release/0.5", "origin/main:refs/heads/release/0.5.1");
  r.land("release/0.4.1", "fix: urgent (#7)", undefined, "v0.4.0");
  assert.deepEqual(plan(r.git), [{ version: "0.4", target: "release/0.5", missing: ["refs/remotes/origin/release/0.4.1"] }]);
  r.git("push", "-q", "origin", ":refs/heads/release/0.5");
  r.git("fetch", "-q", "--prune", "origin");
  assert.deepEqual(plan(r.git), [{ version: "0.4", target: "main", missing: ["refs/remotes/origin/release/0.4.1"] }]);
});

test("branches older than the last release, and other names, are left alone", (t) => {
  const r = repo(t);
  r.land("release/0.3", "fix: old");
  r.land("release/0.5-try", "fix: other");
  assert.deepEqual(plan(r.git), []);
});

test("0.10 comes after 0.9", (t) => {
  const r = repo(t);
  r.land("release/0.9", "fix: a");
  r.land("release/0.10", "fix: b");
  assert.deepEqual(plan(r.git).map((i) => `${i.version} ${i.target}`), ["0.9 release/0.10", "0.10 main"]);
});

test("conflicting files are named", (t) => {
  const r = repo(t);
  const ours = r.land("release/0.5", "fix: a", "ours\n");
  assert.deepEqual(conflicts(r.git, "origin/main", ours), []);
  r.land("main", "feat: b", "theirs\n");
  assert.deepEqual(conflicts(r.git, "origin/main", ours), ["a.txt"]);
});

test("only issue numbers are taken from a pull request's text", () => {
  assert.deepEqual(closes("Closes #1, resolved: #2\n$(rm -rf) fixes #3; see #4, Part of #5"), [1, 2, 3]);
  assert.deepEqual(closes(null), []);
  assert.deepEqual(failed([{ name: "a", conclusion: "cancelled" }, { name: "b", conclusion: "timed_out" }]), ["b"]);
});
