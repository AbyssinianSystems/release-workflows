// SPDX-License-Identifier: GPL-3.0-or-later
// What the workflows must keep doing, whatever else changes in them.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { gateProblems } from "./check-gate.mjs";

const root = new URL("../", import.meta.url);
/** A workflow without its comments. */
const read = (path) => readFileSync(new URL(path, root), "utf8").split("\n").filter((line) => !/^\s*#/.test(line)).join("\n");
/** The jobs of a workflow as text, by name. */
const jobs = (path) => {
  const parts = read(path).split(/^jobs:$/m)[1].split(/^  ([\w-]+):$/m).slice(1);
  return Object.fromEntries(parts.flatMap((part, i) => (i % 2 ? [] : [[part, parts[i + 1]]])));
};
const needs = (job) => (job.match(/^    needs: \[?([^\]\n]*)\]?$/m)?.[1] ?? "").split(", ").filter(Boolean);
/** A job's permissions, without the comments behind them. */
const permissions = (job) => (job.match(/^    permissions:\n((?:      .*\n)+)/m)?.[1] ?? "").split("\n").map((line) => line.replace(/ #.*/, "").trim()).filter(Boolean).sort();
const folder = ".github/workflows/";
const shared = ["start.yml", "build.yml", "build-parts.yml", "finish.yml", "merge-up.yml"];
const [start, build, parts, finish, mergeUp] = shared.map((name) => jobs(folder + name));
const caller = jobs("examples/release.yml");
const all = [...readdirSync(new URL(folder, root)).map((name) => folder + name), "examples/release.yml", "examples/merge-up.yml"];

test("publishing needs an environment that the maintainer has to approve, from main only", () => {
  const rule = { type: "required_reviewers", reviewers: [{ type: "User", reviewer: { login: "owner" } }] };
  const env = {
    protection_rules: [{ type: "branch_policy" }, rule],
    can_admins_bypass: false,
    deployment_branch_policy: { protected_branches: false, custom_branch_policies: true },
  };
  const main = [{ name: "main", type: "branch" }];
  assert.deepEqual(gateProblems(env, main), []);
  for (const none of [undefined, {}, { ...env, protection_rules: [{ type: "branch_policy" }] }, { ...env, protection_rules: [{ ...rule, reviewers: [] }] }]) {
    assert.match(gateProblems(none, main)[0], /no required reviewer/);
  }
  assert.match(gateProblems({ ...env, can_admins_bypass: true }, main)[0], /Administrators can skip/);
  assert.match(gateProblems({ ...env, deployment_branch_policy: null }, main)[0], /limited to the branch main/);
  for (const policies of [[], [...main, { name: "release/*", type: "branch" }], [{ name: "main", type: "tag" }], [{ name: "*", type: "branch" }]]) {
    assert.match(gateProblems(env, policies)[0], /limited to the branch main/);
  }
});

test("a release starts by hand only, and only for the maintainer", () => {
  assert.equal(read("examples/release.yml").match(/^  (push|pull_request|schedule|workflow_call|workflow_run|issues):/gm), null);
  for (const name of shared) assert.match(read(folder + name), /^on:\n  workflow_call:/m, name);
  const first = (job) => job.split(/^      - /m)[1];
  assert.match(first(start.plan), /triggering_actor[^]*== Rihoj/);
  assert.match(first(finish.publish), /triggering_actor[^]*== Rihoj/);
});

test("only main and release branches can be named", () => {
  const pattern = new RegExp(read(`${folder}start.yml`).match(/"\$BRANCH" =~ (\S+) \]\]/)[1]);
  for (const branch of ["main", "release/0.5", "release/0.10", "release/0.5.1", "release/1.0.12"]) assert.match(branch, pattern);
  for (const branch of ["release/0.5.0", "release/0.5.01", "release/0.5.1.1", "release/v0.5.1", "release/0.5.1-rc", "feat/x", "release/0.5 x"]) assert.doesNotMatch(branch, pattern);
});

test("nothing is tagged or published without the approval", () => {
  assert.match(finish.approve, /^    environment: release$/m);
  assert.deepEqual(needs(finish.approve), ["ready"]);
  assert.ok(needs(finish.publish).includes("approve"));
  // A status function in `if` would run the job without the approval.
  for (const [name, job] of Object.entries(finish)) assert.doesNotMatch(job, /^    if:/m, name);
  assert.doesNotMatch(caller.finish, /^    if:/m);
  assert.deepEqual(needs(caller.finish), Object.keys(caller).filter((name) => name !== "finish"));
  // The app's token, which is what can tag, exists only after it.
  for (const [name, job] of [start, build, parts, finish].flatMap(Object.entries)) if (name !== "publish") assert.doesNotMatch(job, /create-github-app-token/, name);
});

test("what is published is what was checked", () => {
  assert.match(finish.ready, /check-run\.mjs/);
  assert.match(finish.ready, /check-files\.mjs/);
  const steps = finish.publish.split(/^      - /m);
  const at = (text) => steps.findIndex((step) => step.includes(text));
  assert.ok(at('== "$SUMS"') > 0 && at('== "$SUMS"') < at("create-github-app-token"));
});

test("a dry run changes nothing", () => {
  const changing = finish.publish.split(/^      - /m).slice(1).filter((step) => /git\/refs|gh release/.test(step));
  assert.equal(changing.length, 2);
  for (const step of changing) assert.match(step, /^        if: inputs\.mode == 'release'$/m);
});

test("the tested commit is kept until the run succeeds, so that failed jobs can be re-run", () => {
  assert.deepEqual(needs(finish.cleanup), ["publish"]);
});

test("each job gets only the access it needs", () => {
  for (const name of shared) assert.match(read(folder + name), /^permissions: \{\}$/m, name);
  assert.deepEqual(permissions(start.plan), ["contents: read", "pull-requests: read"]);
  assert.deepEqual(permissions(build.build), ["contents: read"]);
  for (const [name, job] of Object.entries(parts)) assert.deepEqual(permissions(job), ["contents: read"], name);
  assert.deepEqual(permissions(finish.ready), ["actions: read", "contents: read"]);
  assert.deepEqual(permissions(finish.publish), ["id-token: write"]);
  assert.deepEqual(permissions(finish.cleanup), ["contents: write"]);
});

test("the callers grant exactly what the called jobs ask for", () => {
  const merged = (called) => {
    const found = {};
    for (const line of Object.values(called).flatMap(permissions)) {
      const [scope, level] = line.split(": ");
      if (found[scope] !== "write") found[scope] = level;
    }
    return Object.entries(found).map((pair) => pair.join(": ")).sort();
  };
  assert.deepEqual(permissions(caller.start), merged(start));
  assert.deepEqual(permissions(caller.finish), merged(finish));
  assert.deepEqual(permissions(jobs("examples/merge-up.yml")["merge-up"]), merged(mergeUp));
  // These run the project's code with the workflow's `contents: read`.
  for (const name of ["build", "build-mac"]) assert.deepEqual(permissions(caller[name]), [], name);
  assert.match(read("examples/release.yml"), /^permissions:\n  contents: read\n\n/m);
});

test("only jobs that can do no harm run code that is not from here", () => {
  for (const [name, job] of Object.entries({ ...start, ...finish, ...mergeUp })) {
    if (name !== "plan") assert.doesNotMatch(job, /npm |plan\.mjs|semantic-release|setup-node|cargo |package\.sh/, name);
  }
});

test("the check-project action runs this repository's script on the project", () => {
  const action = read("check-project/action.yml");
  assert.match(action, /^  using: composite$/m);
  assert.match(action, /node "\$GITHUB_ACTION_PATH\/\.\.\/scripts\/check-project\.mjs" "\$PROJECT"$/m);
  assert.doesNotMatch(action, /continue-on-error|run: .*\$\{\{/);
});

test("the scripts come from the same commit as the workflow", () => {
  for (const name of shared) {
    for (const step of read(folder + name).split(/^      - /m).filter((s) => s.includes("actions/checkout@"))) {
      assert.match(step, /repository: \$\{\{ job\.workflow_repository \}\}\n\s+ref: \$\{\{ job\.workflow_sha \}\}\n\s+path: shared\n\s+persist-credentials: false/, name);
    }
  }
});

test("only a dry run saves the cache, and the version commit is tested", () => {
  assert.match(build.build, /save-if: \$\{\{ inputs\.mode == 'dry-run' \}\}/);
  assert.match(build.build, /fetch\.sh commit "\$SHA" project/);
  assert.match(build.build, /- run: cargo test --workspace --locked$/m);
  assert.doesNotMatch(build.build, /continue-on-error/);
  for (const path of all.filter((p) => !/\/build(-parts)?\.yml$/.test(p))) assert.doesNotMatch(read(path), /cache:|actions\/cache|rust-cache/, path);
});

test("building in parts packs only what this run built and tested, and checks it like build.yml", () => {
  assert.deepEqual(needs(parts.build), ["test", "part"]);
  for (const [name, job] of Object.entries(parts)) {
    // A status function would pack without the tests; a skipped job stops the release.
    assert.doesNotMatch(job, /^    if:|continue-on-error/m, name);
    assert.match(job, /fetch\.sh commit "\$SHA" project/, name);
    // Only a dry run saves a cache, and no two jobs share one.
    for (const step of job.split(/^      - /m).filter((s) => s.includes("rust-cache@"))) assert.match(step, /save-if: \$\{\{ inputs\.mode == 'dry-run' \}\}/, name);
  }
  assert.match(parts.test, /- run: cargo test --workspace --locked$/m);
  const keys = Object.values({ ...parts, old: build.build }).flatMap((job) => job.match(/shared-key: .*/g) ?? []);
  assert.equal(new Set(keys).size, 3);
  assert.equal(keys.length, 3);
  // From the packed archive on, both do the same.
  const checks = (job) => job.slice(job.indexOf("- name: Unpack"));
  assert.match(checks(build.build), /check-glibc[^]*check-archive[^]*release-files-/);
  assert.equal(checks(parts.build).trim(), checks(build.build).trim());
  // finish.yml publishes every artifact with that name.
  assert.doesNotMatch(parts.part, /name: release-files-/);
});

test("the parts reach package.sh, and a commit without build-part.sh is packed the old way", () => {
  const script = (job, name) => job.match(new RegExp(`- name: ${name}\\n[^]*?run: \\|\\n((?: {10}.*\\n)+)`))[1].replace(/^ {10}/gm, "");
  const temp = mkdtempSync(join(tmpdir(), "parts-"));
  const project = join(temp, "project");
  const write = (name, lines) => writeFileSync(join(project, "scripts", name), lines.join("\n"));
  const run = (text, runner, env) =>
    execFileSync("bash", ["--noprofile", "--norc", "-eo", "pipefail", "-c", text], {
      cwd: project,
      env: { ...process.env, RUNNER_TEMP: join(temp, runner), GITHUB_OUTPUT: join(temp, "output"), ...env },
      encoding: "utf8",
    });
  mkdirSync(join(project, "scripts"), { recursive: true });
  const release = (runners) => {
    // Each job has a runner of its own. The artifacts carry the tar files over.
    const files = join(temp, runners, "part-files");
    mkdirSync(files, { recursive: true });
    for (const PART of ["one", "two"]) {
      mkdirSync(join(temp, runners + PART));
      run(script(parts.part, "Build the part"), runners + PART, { PART });
      writeFileSync(join(files, `${PART}.tar`), readFileSync(join(temp, runners + PART, `${PART}.tar`)));
    }
    run(script(parts.build, "Pack"), runners, { TAG: "v1.0.0", NAMES: '["one", "two"]' });
    return readFileSync(join(project, "app.zip"), "utf8");
  };
  try {
    write("package.sh", ["set -e", 'test -x "$PARTS/one/program"', 'cat "$PARTS"/{one,two}/program >app.zip', "echo app.zip"]);
    write("build-part.sh", ['echo "$1" >"$2/program"', 'chmod +x "$2/program"']);
    assert.equal(release("a"), "one\ntwo\n");
    assert.match(readFileSync(join(temp, "output"), "utf8"), /^archive=app\.zip$/m);
    mkdirSync(join(temp, "bad"));
    assert.throws(() => run(script(parts.build, "Pack"), "bad", { TAG: "v1.0.0", NAMES: "one, two" }), /parse error/);
    write("build-part.sh", []);
    assert.throws(() => release("b"), /put nothing in its folder/);
    rmSync(join(project, "scripts/build-part.sh"));
    write("package.sh", ["echo old >app.zip", "echo app.zip"]);
    assert.equal(release("c"), "old\n");
  } finally {
    rmSync(temp, { recursive: true });
  }
});

test("macOS comes after everything cheaper", () => {
  assert.doesNotMatch(caller.build, /macos/);
  assert.match(caller["build-mac"], /macos/);
  assert.ok(needs(caller["build-mac"]).includes("build"));
});

test("no workflow runs with secrets on behalf of a pull request, or takes all of them", () => {
  for (const path of all) assert.doesNotMatch(read(path), /pull_request_target|secrets: inherit|cache-mode/, path);
});

test("inputs and event values reach a script only through env", () => {
  for (const path of all) {
    for (const [, body] of read(path).matchAll(/^ +(?:- )?run: \|\n((?: {10,}.*\n|\n)+)/gm)) assert.doesNotMatch(body, /\$\{\{/, path);
    assert.doesNotMatch(read(path), /^ +(?:- )?run: [^|>\n].*\$\{\{/m, path);
  }
});

test("every action is pinned to a full commit", () => {
  for (const path of all) {
    for (const [, ref] of read(path).matchAll(/uses: \S+@(\S+)/g)) assert.match(ref, /^[0-9a-f]{40}$/, path);
  }
});

test("merging up ignores forks", () => {
  const job = mergeUp["merge-up"];
  assert.match(job, /workflow_run\.head_repository\.full_name == github\.repository/);
  assert.match(job, /github\.ref == 'refs\/heads\/main'/);
  // A name from the event is text a contributor can choose.
  assert.doesNotMatch(job.split(/^    steps:$/m)[1], /github\.event\./);
});

test("the locks let the release app pass, and only it may tag", () => {
  const who = (name) => (JSON.parse(readFileSync(new URL(`rulesets/${name}.json`, root), "utf8")).bypass_actors ?? []).map((actor) => actor.actor_type);
  assert.deepEqual(who("lock-version-tags"), ["Integration"]);
  assert.deepEqual(who("lock-branches"), ["OrganizationAdmin", "Integration"]);
  for (const name of ["no-force-push", "version-tags"]) assert.deepEqual(who(name), [], name);
});
