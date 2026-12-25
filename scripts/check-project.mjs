// SPDX-License-Identifier: GPL-3.0-or-later
//
// Checks how a project calls these workflows.
//
//   node scripts/check-project.mjs <project>
//       in the project's CI, through the check-project action. Problems fail it
//   node scripts/check-project.mjs <project> <commit> release|dry-run|version-only
//       before a release starts. <commit> is the one these scripts are from, and
//       problems stop only a release
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Why `workflows`, texts by file name, are not safe to release with. Without
 * `commit` they only have to agree with each other: an action cannot rely on
 * being told the commit it was called at, and its own line is in one of them.
 */
export function projectProblems(workflows, commit) {
  const found = [];
  const pins = [];
  for (const [file, text] of Object.entries(workflows)) {
    const lines = text.split("\n").filter((line) => !/^\s*#/.test(line));
    for (const line of lines) {
      const ref = line.match(/uses:\s*["']?AbyssinianSystems\/release-workflows\/[^@\s]+@([^\s"'#]+)/i)?.[1];
      if (ref) pins.push({ file, ref });
      // Runs for other people's pull requests, with this repository's secrets.
      if (/\bpull_request_target\b/.test(line)) found.push(`${file} uses pull_request_target, which is banned.`);
      // Would let a run that an outsider can start write the cache a release reads.
      if (/\bcache-mode:\s*["']?write/.test(line)) found.push(`${file} sets \`cache-mode\` to write, so a pull request could reach the release's cache.`);
    }
  }
  if (!commit && !pins.length) found.push("No workflow uses release-workflows.");
  // The first full commit is the one the others are compared with.
  const same = commit ?? pins.find(({ ref }) => /^[0-9a-f]{40}$/.test(ref))?.ref;
  for (const { file, ref } of pins) {
    if (ref !== same) found.push(`${file} uses release-workflows at ${ref}, ${commit ? `but this run is at ${same}` : same ? `and another line at ${same}` : "which is not a full commit"}. Every file has to name the same full commit.`);
  }
  return [...new Set(found)];
}

function main([project, commit, mode]) {
  const stop = !commit || mode === "release";
  const folder = join(project, ".github/workflows");
  const names = existsSync(folder) ? readdirSync(folder).filter((name) => /\.ya?ml$/.test(name)) : [];
  const found = projectProblems(Object.fromEntries(names.map((name) => [name, readFileSync(join(folder, name), "utf8")])), commit);
  for (const problem of found) console.log(`::${stop ? "error" : "warning"}::${problem}`);
  if (!found.length) console.log("ok");
  else if (stop) process.exit(1);
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
