// SPDX-License-Identifier: GPL-3.0-or-later
//
// Checks the files a release would ship and describes them on the run's page.
//
//   node scripts/check-files.mjs <project> <folder with the files> <tag> <commit>
//
// Writes `title` and `sums` as outputs. `publish` compares `sums`, so what is
// published is what was approved.
import { createHash } from "node:crypto";
import { appendFileSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expectedFiles, readConfig } from "./config.mjs";

/** Why `names`, the files that were built, are not the ones a release of `tag` ships. */
export function fileProblems(config, tag, names) {
  const expected = expectedFiles(config, tag);
  return [
    ...expected.filter((name) => !names.includes(name)).map((name) => `${name} was not built.`),
    ...names.filter((name) => !expected.includes(name)).map((name) => `${name} is not a file that .github/release.json lists.`),
  ];
}

const sha256 = (path) => createHash("sha256").update(readFileSync(path)).digest("hex");

/** The files with their SHA-256, as `sha256sum *` prints them. Throws when a .sha256 file says something else. */
export function sums(folder) {
  // By code unit, the order that `LC_ALL=C` gives the shell.
  const names = readdirSync(folder).sort();
  for (const name of names.filter((n) => n.endsWith(".sha256"))) {
    const archive = name.slice(0, -".sha256".length);
    if (readFileSync(join(folder, name), "utf8") !== `${sha256(join(folder, archive))}  ${archive}\n`) throw new Error(`${name} does not fit ${archive}.`);
  }
  return names.map((name) => `${sha256(join(folder, name))}  ${name}\n`).join("");
}

function main([project, folder, tag, commit]) {
  const { env } = process;
  const config = readConfig(project);
  const found = fileProblems(config, tag, readdirSync(folder));
  for (const problem of found) console.log(`::error::${problem}`);
  if (found.length) process.exit(1);
  const list = sums(folder);
  const shown = list.split("\n").filter((line) => line && !line.endsWith(".sha256")).join("\n");
  const text = `## ${tag} is built and tested, from commit ${commit}\n\n\`\`\`\n${shown}\n\`\`\`\n\nThe files are under Artifacts, to try before approving.${config.approvalNote ? ` ${config.approvalNote}` : ""}\n`;
  console.log(text);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, text);
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `title=${config.title}\nsums=${createHash("sha256").update(list).digest("hex")}\n`);
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
