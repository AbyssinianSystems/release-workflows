// SPDX-License-Identifier: GPL-3.0-or-later
//
// Checks how a project calls these workflows, before a release starts.
//
//   node scripts/check-project.mjs <project> <commit> release|dry-run|version-only
//
// <project> is a checkout of main and <commit> the one these scripts are from.
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/** Why `workflows`, texts by file name, are not safe to release with. */
export function projectProblems(workflows, commit) {
  const found = [];
  for (const [file, text] of Object.entries(workflows)) {
    const lines = text.split("\n").filter((line) => !/^\s*#/.test(line));
    for (const line of lines) {
      const ref = line.match(/uses:\s*["']?AbyssinianSystems\/release-workflows\/[^@\s]+@([^\s"'#]+)/i)?.[1];
      if (ref && ref !== commit) found.push(`${file} uses release-workflows at ${ref}, but this run is at ${commit}. Every file has to name the same full commit.`);
      // Runs for other people's pull requests, with this repository's secrets.
      if (/\bpull_request_target\b/.test(line)) found.push(`${file} uses pull_request_target, which is banned.`);
      // Would let a run that an outsider can start write the cache a release reads.
      if (/\bcache-mode:\s*["']?write/.test(line)) found.push(`${file} sets \`cache-mode\` to write, so a pull request could reach the release's cache.`);
    }
  }
  return [...new Set(found)];
}

function main([project, commit, mode]) {
  const folder = join(project, ".github/workflows");
  const names = existsSync(folder) ? readdirSync(folder).filter((name) => /\.ya?ml$/.test(name)) : [];
  const found = projectProblems(Object.fromEntries(names.map((name) => [name, readFileSync(join(folder, name), "utf8")])), commit);
  for (const problem of found) console.log(`::${mode === "release" ? "error" : "warning"}::${problem}`);
  if (!found.length) console.log("ok");
  else if (mode === "release") process.exit(1);
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
