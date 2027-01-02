// SPDX-License-Identifier: GPL-3.0-or-later
//
// The release notes, as a semantic-release plugin. plan.mjs loads it.
import { execFileSync } from "node:child_process";
import { generateNotes as writeNotes } from "@semantic-release/release-notes-generator";
import { ownCommits } from "./cut-steps.mjs";

// Scopes that are not written like a word.
const SPELLED = new Map(["API", "CI", "CLI", "E2E", "JSONL", "UI"].map((word) => [word.toLowerCase(), word]));

/** The header of a scope: `world-info` is World info. */
function scopeTitle(scope) {
  const words = scope.replaceAll("-", " ");
  return SPELLED.get(scope.toLowerCase()) ?? words.charAt(0).toUpperCase() + words.slice(1);
}

/** The entries under one type: first those without a scope, then a header per scope, by name. */
function byScope(entries, scopeOf, line) {
  const list = (some) => some.map((entry) => `* ${line(entry)}`).join("\n");
  const scopes = Map.groupBy(entries, (entry) => scopeTitle(scopeOf(entry) ?? ""));
  const plain = scopes.get("") ?? [];
  scopes.delete("");
  const named = [...scopes].sort(([a], [b]) => a.localeCompare(b, "en"));
  return [plain.length && list(plain), ...named.map(([title, some]) => `#### ${title}\n\n${list(some)}`)].filter(Boolean).join("\n\n");
}

/** Stands in for the preset's template, which repeats the scope on every line. The preset still writes the links. */
function template(context) {
  const { headerPartial, commitPartial, noteGroups, commitGroups } = context;
  return [
    headerPartial(context),
    ...noteGroups.map(({ title, notes }) => `### ⚠ ${title}\n\n${byScope(notes, (note) => note.commit.scope, (note) => note.text)}`),
    ...commitGroups.map(({ title, commits }) => {
      const body = byScope(commits, (commit) => commit.scope, (commit) => commitPartial(context, { ...commit, scope: "" }));
      return title ? `### ${title}\n\n${body}` : body;
    }),
  ].join("\n\n");
}

/** The title of a commit without the numbers GitHub puts behind it. A copied fix gets a second one, or another. */
const titleOf = (message) => message.split("\n")[0].replace(/(\s*\(#\d+\))+\s*$/, "").trim();

/**
 * Whether the last release has a copy of this commit: one with the same title
 * that is not behind it in history. One that is behind it is older work, and a
 * second fix may have the title of the first. A copy the release took back does
 * not count.
 */
function shipped(git, tag, { hash, message }) {
  const others = git("log", "--format=%H%x1f%B%x1e", `${hash}..${tag}`).split("\x1e").map((text) => text.trim().split("\x1f"));
  const back = new Set(others.flatMap(([, text = ""]) => [...text.matchAll(/^This reverts commit ([0-9a-f]+)/gm)].map(([, sha]) => sha)));
  return others.some(([sha, text = ""]) => titleOf(text) === titleOf(message) && !back.has(sha));
}

/**
 * The text of a merge commit that counts: its title and what it says breaks.
 * GitHub can put the whole pull request text in it, and the numbers in there
 * can be of work that was left out.
 */
function mergeMessage(message) {
  const breaks = message.match(/^BREAKING[ -]CHANGE: [^]*?(?=\n\s*\n|$(?![^]))/gm) ?? [];
  return [message.split("\n")[0], ...breaks].join("\n\n");
}

export async function generateNotes(config, context) {
  const { cwd, env, lastRelease, commits } = context;
  const git = (...args) => execFileSync("git", args, { cwd, env, encoding: "utf8", maxBuffer: 64 << 20 }).trim();
  const own = ownCommits(git, lastRelease.gitHead);
  // A breaking change is listed wherever it sits: the notes must say when one does.
  const breaking = /^\w+(\([^)]*\))?!:|^BREAKING[ -]CHANGE:/m;
  const merges = new Set(git("rev-list", "--merges", `${lastRelease.gitHead}..HEAD`).split("\n"));
  const listed = commits
    .filter((c) => (own.has(c.hash) || breaking.test(c.message)) && !shipped(git, lastRelease.gitHead, c))
    .map((c) => (merges.has(c.hash) ? { ...c, message: mergeMessage(c.message) } : c));
  // plan.mjs points semantic-release at a copy on this machine. The links go to GitHub.
  const options = { ...context.options, repositoryUrl: `https://github.com/${env.GITHUB_REPOSITORY}` };
  return writeNotes({ preset: "conventionalcommits", writerOpts: { template }, ...config }, { ...context, options, commits: listed });
}
