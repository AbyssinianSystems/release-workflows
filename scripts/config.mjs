// SPDX-License-Identifier: GPL-3.0-or-later
//
// Reads a project's .github/release.json. Always main's copy: the checkout of
// the commit that started the run, never the release branch.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const text = (value) => typeof value === "string" && value.trim() !== "" && !/[\r\n]/.test(value);
const texts = (value) => Array.isArray(value) && value.every(text);
/** A folder inside the repository, as a relative path. */
const folder = (value) => text(value) && !/^[/\\]|\\|:/.test(value) && !value.split("/").includes("..");

/** Each key: whether it is needed, what it must be, and the check. */
const KEYS = {
  title: [true, "a name", text],
  checks: [true, "the CI checks that must have passed, at least one", (v) => texts(v) && v.length > 0],
  files: [true, "the archives of a release, at least one, each with {tag} in its name", (v) => texts(v) && v.length > 0 && v.every((n) => n.includes("{tag}") && /^[\w.{}-]+$/.test(n))],
  cargo: [true, "the folders of the Cargo workspaces that carry the version, the first one leading", (v) => texts(v) && v.length > 0 && v.every(folder)],
  npm: [false, "the folders of the npm packages that carry the version", (v) => texts(v) && v.every(folder)],
  reviewPaths: [false, "more paths that decide how a release is built", texts],
  approvalNote: [false, "a line of text", text],
  mergeUpNote: [false, "a line of text", text],
};

/** Why `config` cannot be used. */
export function configProblems(config) {
  if (config === null || typeof config !== "object" || Array.isArray(config)) return ["It must be a JSON object."];
  return [
    ...Object.keys(config).filter((key) => key !== "$schema" && !Object.hasOwn(KEYS, key)).map((key) => `\`${key}\` is not a setting.`),
    ...Object.entries(KEYS).flatMap(([key, [needed, what, good]]) => {
      if (config[key] === undefined) return needed ? [`\`${key}\` is missing: ${what}.`] : [];
      return good(config[key]) ? [] : [`\`${key}\` must be ${what}.`];
    }),
  ];
}

/** The settings, with every optional list filled in. Throws when the file is missing or wrong. */
export function readConfig(root) {
  const path = join(root, ".github/release.json");
  if (!existsSync(path)) throw new Error("There is no .github/release.json on main.");
  const config = JSON.parse(readFileSync(path, "utf8"));
  const found = configProblems(config);
  if (found.length) throw new Error(`.github/release.json: ${found.join(" ")}`);
  return { npm: [], reviewPaths: [], ...config };
}

/** What a release of `tag` ships: every archive and its checksum. */
export const expectedFiles = (config, tag) =>
  config.files.map((name) => name.replaceAll("{tag}", tag)).flatMap((name) => [name, `${name}.sha256`]).sort();
