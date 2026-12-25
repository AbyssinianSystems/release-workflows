// SPDX-License-Identifier: GPL-3.0-or-later
//
// Stops a release when CI has not passed on the commit it starts from. The
// release builds and tests that commit again, but leaves formatting and clippy
// to CI.
//
//   node scripts/check-ci.mjs <project> <commit> release|dry-run|version-only
//
// <project> is a checkout of main, for the names of the checks.
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { readConfig } from "./config.mjs";

/**
 * Why `runs`, the check runs of a commit, do not show that every check in
 * `checks` passed. `pushes` are the check suites of its push runs. Only those
 * count: a merge up starts at the release branch's own commit, and its pull
 * request's CI tests that commit merged with main.
 */
export function ciProblems(checks, runs, pushes) {
  return checks.flatMap((name) => {
    const [last] = runs
      .filter((run) => run.name === name && run.app?.slug === "github-actions" && pushes.includes(run.check_suite?.id))
      .sort((a, b) => b.started_at.localeCompare(a.started_at));
    if (!last) return [`CI has not run on this commit: there is no \`${name}\`.`];
    if (last.status !== "completed") return [`CI is still running on this commit: ${last.html_url}`];
    if (last.conclusion !== "success") return [`\`${name}\` did not pass on this commit (${last.conclusion}): ${last.html_url}`];
    return [];
  });
}

function main([project, commit, mode]) {
  const pages = (path) =>
    JSON.parse(execFileSync("gh", ["api", "--paginate", "--slurp", `repos/${process.env.GITHUB_REPOSITORY}/${path}`], { encoding: "utf8", maxBuffer: 64 << 20 }));
  const runs = pages(`commits/${commit}/check-runs?per_page=100`).flatMap((page) => page.check_runs);
  const pushes = pages(`actions/runs?head_sha=${commit}&event=push&per_page=100`).flatMap((page) => page.workflow_runs.map((run) => run.check_suite_id));
  const found = ciProblems(readConfig(project).checks, runs, pushes);
  for (const problem of found) console.log(`::${mode === "release" ? "error" : "warning"}::${problem}`);
  if (!found.length) console.log("ok");
  else if (mode === "release") process.exit(1);
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
