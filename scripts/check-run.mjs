// SPDX-License-Identifier: GPL-3.0-or-later
//
// Stops a release when a job of its run did not pass. GitHub lets a job go on
// after one that was skipped, so getting to the last jobs proves nothing.
//
//   node scripts/check-run.mjs <run id>
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

/** The jobs that have to be there, by the end of their name. The systems are checked by their files. */
export const JOBS = ["plan", "cut", "build"];

const base = (name) => name.split(" / ").at(-1).replace(/ \(.*\)$/, "");

/** Why `jobs`, the jobs of a run, do not show that everything before the approval passed. */
export function runProblems(jobs) {
  return [
    ...JOBS.filter((job) => !jobs.some(({ name }) => base(name) === job)).map((job) => `The job \`${job}\` did not run.`),
    ...jobs.flatMap(({ name, status, conclusion }) => {
      if (status === "completed") return conclusion === "success" ? [] : [`\`${name}\` did not pass (${conclusion}).`];
      // This check's own job is still running.
      if (status === "in_progress" && base(name) !== "ready") return [`\`${name}\` is still running. The \`finish\` job has to name it in \`needs\`.`];
      return [];
    }),
  ];
}

function main([run]) {
  const path = `repos/${process.env.GITHUB_REPOSITORY}/actions/runs/${run}/jobs?filter=latest&per_page=100`;
  const pages = JSON.parse(execFileSync("gh", ["api", "--paginate", "--slurp", path], { encoding: "utf8", maxBuffer: 64 << 20 }));
  const found = runProblems(pages.flatMap((page) => page.jobs));
  for (const problem of found) console.log(`::error::${problem}`);
  if (found.length) process.exit(1);
  console.log("ok");
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
