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

/** Why `runs`, the check runs of a commit, do not show that every check in `checks` passed. */
export function ciProblems(checks, runs) {
  return checks.flatMap((name) => {
    const [last] = runs
      .filter((run) => run.name === name && run.app?.slug === "github-actions")
      .sort((a, b) => b.started_at.localeCompare(a.started_at));
    if (!last) return [`CI has not run on this commit: there is no \`${name}\`.`];
    if (last.status !== "completed") return [`CI is still running on this commit: ${last.html_url}`];
    if (last.conclusion !== "success") return [`\`${name}\` did not pass on this commit (${last.conclusion}): ${last.html_url}`];
    return [];
  });
}

function main([project, commit, mode]) {
  const path = `repos/${process.env.GITHUB_REPOSITORY}/commits/${commit}/check-runs?per_page=100`;
  const pages = JSON.parse(execFileSync("gh", ["api", "--paginate", "--slurp", path], { encoding: "utf8", maxBuffer: 64 << 20 }));
  const found = ciProblems(readConfig(project).checks, pages.flatMap((page) => page.check_runs));
  for (const problem of found) console.log(`::${mode === "release" ? "error" : "warning"}::${problem}`);
  if (!found.length) console.log("ok");
  else if (mode === "release") process.exit(1);
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
