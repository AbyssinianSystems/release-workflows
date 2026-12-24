// SPDX-License-Identifier: GPL-3.0-or-later
//
// Works out the next version of a release branch and its notes, and writes them
// down for cut.mjs. It changes nothing.
//
//   node scripts/plan.mjs <project> <tree> <branch> <mode> <folder to write to>
//
// <project> is a checkout of main, for its settings. <tree> is the branch.
//
// semantic-release takes its settings from here, but it also loads a config
// file if the branch has one, and that can run code. So this runs in a job of
// its own that can only read, and cut.mjs checks everything it is handed. Keep
// tokens that can write out of this job.
//
// semantic-release runs in dry-run mode only, for the version and the notes:
// left to itself it tags before anything is built.
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import semanticRelease from "semantic-release";
import { readConfig } from "./config.mjs";
import { belongs, issues, lastTag, nextPatch, ownCommits, problems, pullRequests } from "./cut-steps.mjs";

const [project, root, branch, mode, folder] = process.argv.slice(2);
const { env } = process;
const run = (command, args) => execFileSync(command, args, { cwd: root, env, encoding: "utf8", maxBuffer: 64 << 20 }).trim();
const git = (...args) => run("git", args);
const api = (path) => JSON.parse(run("gh", ["api", `repos/${env.GITHUB_REPOSITORY}/${path}`]));
const summary = (text) => {
  console.log(text);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${text}\n`);
};
const strict = mode === "release";

const found = problems(git, root, branch, readConfig(project));
for (const problem of found) console.log(`::${strict ? "error" : "warning"}::${problem}`);
if (found.length && strict) process.exit(1);

const base = git("rev-parse", "HEAD");
const since = lastTag(git);
if (!since) process.exit(1);

// semantic-release wants to be allowed to push, also for a dry run. It gets a
// copy of the branch on this machine, so this job needs no token that can write.
const copy = join(mkdtempSync(join(tmpdir(), "release-plan-")), "repo.git");
// Its HEAD has to name the branch, or semantic-release cannot fetch from it.
execFileSync("git", ["init", "-q", "--bare", `--object-format=${git("rev-parse", "--show-object-format")}`, `--initial-branch=${branch}`, copy]);
git("push", "-q", copy, `HEAD:refs/heads/${branch}`, "--tags");

// Before 1.0 a breaking change raises the minor version. Going to 1.0.0 is a
// decision, not something a commit title does.
const releaseRules = since.startsWith("v0.") ? [{ breaking: true, release: "minor" }] : [];

const result = await semanticRelease(
  {
    dryRun: true,
    branches: [branch],
    repositoryUrl: pathToFileURL(copy).href,
    tagFormat: "v${version}",
    plugins: [["@semantic-release/commit-analyzer", { preset: "conventionalcommits", releaseRules }], fileURLToPath(new URL("./notes.mjs", import.meta.url))],
  },
  // It reads the branch from the workflow's ref, which is always main.
  { cwd: root, env: { ...env, GITHUB_REF: `refs/heads/${branch}`, GITHUB_REF_NAME: branch } },
);

let version = result ? result.nextRelease.version : undefined;
let notes = result ? result.nextRelease.notes : "";
if (!version) {
  summary("Nothing to release: no `feat`, `fix`, `perf`, `revert` or breaking change since the last release.");
  if (mode !== "dry-run") process.exit(strict ? 1 : 0);
  version = nextPatch(since.slice(1));
  notes = "";
  summary(`The dry run goes on as ${version}.`);
}
summary(`## v${version} from ${branch}\n\n${notes}\n`);
if (!belongs(version, branch)) {
  const text = `The pull request titles make this v${version}, which does not belong to ${branch}. Nothing was committed.`;
  console.log(`::${strict ? "error" : "warning"}::${text}`);
  if (strict) process.exit(1);
}

// To compare with the milestone. They close when the work reaches main, not here.
const subjects = [...ownCommits(git, since)].map((sha) => git("log", "-1", "--format=%s", sha));
const named = issues(pullRequests(subjects).map((number) => api(`pulls/${number}`).body));
summary(named.length ? `Issues named by its pull requests: ${named.map((n) => `#${n}`).join(", ")}` : "No pull request in this release names an issue.");

mkdirSync(folder, { recursive: true });
writeFileSync(join(folder, "plan.json"), `${JSON.stringify({ version, base })}\n`);
writeFileSync(join(folder, "notes.md"), `${notes.trim()}\n`);
if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `version=${version}\n`);
