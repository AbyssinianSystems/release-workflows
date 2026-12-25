// SPDX-License-Identifier: GPL-3.0-or-later
//
// Commits the version that plan.mjs worked out on top of a release branch.
// That commit is what gets built, tested and, last of all, tagged. Nothing
// here makes a tag or touches a branch.
//
//   node scripts/cut.mjs <project> <tree> <branch> release|dry-run <plan folder>
//
// <project> is a checkout of main, for its settings. <tree> is the branch.
//
// This job holds a token that can write, so it runs only this repository's
// scripts and nothing from the project. The plan comes from a job that ran the
// branch's release config, so it is checked here before it is used.
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { readConfig } from "./config.mjs";
import { belongs, commitVersion, planProblems, problems } from "./cut-steps.mjs";

const [project, root, branch, mode, folder] = process.argv.slice(2);
const { env } = process;
const git = (...args) => execFileSync("git", args, { cwd: root, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 << 20 }).trim();
const stop = (...texts) => {
  for (const text of texts) console.log(`::error::${text}`);
  process.exit(1);
};

if (mode !== "release" && mode !== "dry-run") stop(`Nothing is committed in ${mode} mode.`);
const plan = JSON.parse(readFileSync(join(folder, "plan.json"), "utf8"));
const wrong = planProblems(plan, git("rev-parse", "HEAD"));
if (wrong.length) stop(...wrong);
const { version } = plan;
const config = readConfig(project);

const found = problems(git, root, branch, config);
if (!belongs(version, branch)) found.push(`v${version} does not belong to ${branch}.`);
if (found.length && mode === "release") stop(...found);
for (const problem of found) console.log(`::warning::${problem}`);

const sha = commitVersion(git, root, config, version, readFileSync(join(folder, "notes.md"), "utf8"));
// Not a branch: it starts no workflow, no branch rule covers it, and nothing
// can be merged into it by mistake. The last job deletes it. Forced, so that
// this job can run again: the ref is this run's own.
try {
  git("push", "-q", "--force", env.PUSH_URL, `${sha}:refs/cut/${env.GITHUB_RUN_ID}`);
} catch (error) {
  // Not error.message, which repeats the command and the token in it.
  stop(`The version commit could not be pushed. ${String(error.stderr)}`);
}
for (const line of [`sha=${sha}`, `tag=v${version}`]) {
  console.log(line);
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `${line}\n`);
}
