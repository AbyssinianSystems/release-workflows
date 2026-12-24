// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { currentVersion, setVersion, updateChangelog } from "./set-version.mjs";

const TOML = '[workspace.package]\nversion = "0.1.0"\n\n[workspace.dependencies]\nother = { version = "0.1.0" }\n';
const LOCK = [
  '[[package]]\nname = "app"\nversion = "0.1.0"\ndependencies = [\n "other",\n]',
  '[[package]]\nname = "core"\nversion = "0.1.0"',
  '[[package]]\nname = "other"\nversion = "0.1.0"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\n',
].join("\n\n");

function files(t, cargo = ["."], npm = []) {
  const root = mkdtempSync(join(tmpdir(), "release-version-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of [...cargo, ...npm]) mkdirSync(join(root, dir), { recursive: true });
  for (const dir of cargo) {
    writeFileSync(join(root, dir, "Cargo.toml"), TOML);
    writeFileSync(join(root, dir, "Cargo.lock"), LOCK);
  }
  for (const dir of npm) {
    writeFileSync(join(root, dir, "package.json"), '{\n  "name": "web",\n  "version": "0.1.0"\n}\n');
    writeFileSync(join(root, dir, "package-lock.json"), '{\n  "name": "web",\n  "version": "0.1.0",\n  "packages": {\n    "": {\n      "version": "0.1.0"\n    },\n    "node_modules/a": {\n      "version": "0.1.0"\n    }\n  }\n}\n');
  }
  return { root, config: { cargo, npm }, read: (name) => readFileSync(join(root, name), "utf8") };
}

test("sets the workspace version and our crates in the lock file, and no dependency", (t) => {
  const { root, config, read } = files(t);
  assert.deepEqual(setVersion(root, config, "0.2.0"), ["Cargo.toml", "Cargo.lock"]);
  assert.equal(currentVersion(root, config), "0.2.0");
  assert.equal(read("Cargo.toml"), TOML.replace('version = "0.1.0"', 'version = "0.2.0"'));
  assert.equal(read("Cargo.lock").match(/version = "0\.2\.0"/g).length, 2);
  assert.match(read("Cargo.lock"), /name = "other"\nversion = "0\.1\.0"/);
});

test("sets it in every Cargo workspace and npm package", (t) => {
  const { root, config, read } = files(t, [".", "crates/host"], ["web"]);
  assert.deepEqual(setVersion(root, config, "0.2.0"), [
    "Cargo.toml", "Cargo.lock", "crates/host/Cargo.toml", "crates/host/Cargo.lock", "web/package.json", "web/package-lock.json",
  ]);
  assert.match(read("crates/host/Cargo.toml"), /^version = "0\.2\.0"$/m);
  assert.equal(JSON.parse(read("web/package.json")).version, "0.2.0");
  const lock = JSON.parse(read("web/package-lock.json"));
  assert.deepEqual([lock.version, lock.packages[""].version, lock.packages["node_modules/a"].version], ["0.2.0", "0.2.0", "0.1.0"]);
});

test("a workspace that is at another version is refused", (t) => {
  const { root, config } = files(t, [".", "guest"]);
  writeFileSync(join(root, "guest/Cargo.toml"), TOML.replace("0.1.0", "0.0.9"));
  assert.throws(() => setVersion(root, config, "0.2.0"), /guest\/Cargo\.toml is at 0\.0\.9, not 0\.1\.0/);
});

const LOG = "# Changelog\n\n## [Unreleased]\n\n## [0.1.0] - 2026-12-21\n\nFirst.\n";

test("adds the generated notes under a new version", () => {
  assert.equal(
    updateChangelog(LOG, "0.2.0", "2027-01-02", "## 0.2.0 (2027-01-02)\n\n### Features\n\n* a\n"),
    "# Changelog\n\n## [Unreleased]\n\n## [0.2.0] - 2027-01-02\n\n### Features\n\n* a\n\n## [0.1.0] - 2026-12-21\n\nFirst.\n",
  );
});

test("keeps what was written by hand", () => {
  const written = LOG.replace("## [Unreleased]\n", "## [Unreleased]\n\nBack up first.\n");
  assert.match(updateChangelog(written, "0.2.0", "2027-01-02", "## 0.2.0\n\n* a"), /## \[Unreleased\]\n\n## \[0\.2\.0\] - 2027-01-02\n\nBack up first\.\n\n\* a\n/);
});

test("a changelog without an Unreleased section is refused", () => {
  assert.throws(() => updateChangelog("# Changelog\n", "0.2.0", "2027-01-02", ""), /no `## \[Unreleased\]` section/);
});
