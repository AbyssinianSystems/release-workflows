// SPDX-License-Identifier: GPL-3.0-or-later
//
// Writes a release's version and its changelog section into the files that carry them.
import { lstatSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const VERSION = /^version = "([^"]+)"/m;

/** The version of the first Cargo workspace. */
export function currentVersion(root, { cargo }) {
  const file = join(cargo[0], "Cargo.toml");
  const found = readFileSync(join(root, file), "utf8").match(VERSION);
  if (!found) throw new Error(`${file} has no version`);
  return found[1];
}

/** Changes one file. The branch decides what is at that path, so a link out of the checkout is refused. */
function edit(root, file, change) {
  let path = root;
  for (const part of file.split("/")) {
    path = join(path, part);
    if (lstatSync(path).isSymbolicLink()) throw new Error(`${file} is or goes through a symbolic link`);
  }
  const before = readFileSync(path, "utf8");
  const after = change(before);
  if (after === before) throw new Error(`${file}: nothing to replace`);
  writeFileSync(path, after);
  return file;
}

/** Sets the version everywhere and returns the files it wrote. */
export function setVersion(root, config, next) {
  const old = currentVersion(root, config);
  const [from, to] = [old, next].map((version) => `version = "${version}"`);
  const at = (dir, name) => join(dir, name).replaceAll("\\", "/");
  return [
    ...config.cargo.flatMap((dir) => [
      // The first one is the workspace's or the package's own. Dependencies come after it.
      edit(root, at(dir, "Cargo.toml"), (text) => {
        const found = text.match(VERSION)?.[1];
        if (found !== old) throw new Error(`${at(dir, "Cargo.toml")} is at ${found}, not ${old}`);
        return text.replace(VERSION, () => to);
      }),
      // Only our own crates: a dependency from a registry can share the number.
      edit(root, at(dir, "Cargo.lock"), (text) =>
        text.split("\n\n").map((block) => (/^source = /m.test(block) ? block : block.replace(`\n${from}`, () => `\n${to}`))).join("\n\n"),
      ),
    ]),
    ...(config.npm ?? []).flatMap((dir) =>
      ["package.json", "package-lock.json"].map((name) =>
        edit(root, at(dir, name), (text) => {
          const json = JSON.parse(text);
          json.version = next;
          if (json.packages) json.packages[""].version = next;
          return `${JSON.stringify(json, null, 2)}\n`;
        }),
      ),
    ),
  ];
}

/**
 * Moves what was written by hand under Unreleased into the new section and adds
 * the notes generated from the commits.
 */
export function updateChangelog(text, version, date, notes) {
  const marker = "## [Unreleased]\n";
  const start = text.indexOf(marker);
  if (start < 0) throw new Error("CHANGELOG.md has no `## [Unreleased]` section");
  const from = start + marker.length;
  const end = text.indexOf("\n## [", from);
  const hand = text.slice(from, end < 0 ? text.length : end).trim();
  // The first line of the generated notes is its own version heading.
  const generated = notes.trim().replace(/^##? .*\n?/, "").trim();
  const body = [hand, generated].filter(Boolean).join("\n\n");
  const rest = end < 0 ? "" : text.slice(end);
  return `${text.slice(0, from)}\n## [${version}] - ${date}\n\n${body}\n${rest}`;
}

export const writeChangelog = (root, version, date, notes) => edit(root, "CHANGELOG.md", (text) => updateChangelog(text, version, date, notes));
