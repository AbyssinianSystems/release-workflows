// SPDX-License-Identifier: GPL-3.0-or-later
//
// The parts of cut.mjs that need only git, kept apart so their tests run
// without installing semantic-release.
import { currentVersion, setVersion, writeChangelog } from "./set-version.mjs";

const lines = (text) => text.split("\n").filter(Boolean);

export const isAncestor = (git, a, b) => {
  try {
    git("merge-base", "--is-ancestor", a, b);
    return true;
  } catch {
    return false;
  }
};

/** The newest release tag. */
export const lastTag = (git) => lines(git("tag", "--list", "v*", "--sort=-v:refname"))[0];

/**
 * What a release branch is for: `{ minor, patch }`. release/0.5 finishes 0.5.0
 * and has no `patch`. release/0.5.1 is made from the tag v0.5.0 and makes that
 * one patch. Undefined for any other name.
 */
export function releaseBranch(name) {
  const [, minor, patch] = name.match(/^release\/(\d+\.\d+)(?:\.([1-9]\d*))?$/) ?? [];
  return minor && { minor, patch: patch && Number(patch) };
}

/**
 * Why `branch`, checked out at `root` where `git` runs, cannot be released
 * now. An empty list means it can. `config` is main's release.json. What main has and the branch does not is
 * for the next version, so it is neither compared nor in the way.
 */
export function problems(git, root, branch, config) {
  const found = [];
  const named = releaseBranch(branch);
  if (!named) found.push(`Releases come from a release/X.Y branch, or release/X.Y.Z for a patch, not ${branch}.`);
  const tag = lastTag(git);
  if (!tag) return [...found, "There is no release tag to count from. Before a project's first release, tag the commit it starts from as v0.0.0."];
  // A patch branch makes one patch, the one after the last tag. Its name says
  // which, so a wrong one is refused before anything else is compared.
  const patch = `release/${nextPatch(tag.slice(1))}`;
  if (named?.patch && branch !== patch) return [...found, `The last release is ${tag}, so the next patch comes from ${patch}, made from that tag, not from ${branch}.`];
  // Without this, the same version would be computed again, and a fix that
  // shipped in the last release could be missing from this one.
  if (!isAncestor(git, tag, "HEAD")) {
    found.push(`${tag} is not in ${branch}. For the next version, merge the merge-up pull request first. For a patch, make ${patch} from the tag.`);
  } else if (`v${currentVersion(root, config)}` !== tag) {
    found.push(`${branch} is at ${currentVersion(root, config)} but the last tag is ${tag}. Only the release workflow changes the version.`);
  }
  return found;
}

/**
 * Whether a version is one that the branch may ship: only X.Y.Z from
 * release/X.Y.Z, and X.Y.0 or a patch of it from release/X.Y. A dry run on main
 * has nothing to compare with.
 */
export function belongs(version, branch) {
  if (branch === "main") return true;
  const named = releaseBranch(branch);
  if (!named) return false;
  return named.patch ? version === `${named.minor}.${named.patch}` : version.startsWith(`${named.minor}.`);
}

/**
 * Commits that count as part of a release: what landed on the branch itself,
 * and every squash merged pull request, wherever a merge up brought it from.
 * Commits inside a merged branch do not. Nothing is read from main: what is
 * only there is for the next version.
 */
export function ownCommits(git, since) {
  const range = `${since}..HEAD`;
  const squashed = lines(git("log", "--no-merges", "--format=%H %s", range)).filter((line) => /\(#\d+\)$/.test(line));
  return new Set([...lines(git("rev-list", "--first-parent", range)), ...squashed.map((line) => line.split(" ")[0])]);
}

/** The pull requests behind those commits, from the titles GitHub writes for a squash and for a merge. */
export function pullRequests(subjects) {
  const found = new Set();
  for (const subject of subjects) {
    const number = subject.match(/\(#(\d+)\)$/)?.[1] ?? subject.match(/^Merge pull request #(\d+) /)?.[1];
    if (number) found.add(Number(number));
  }
  return [...found].sort((a, b) => a - b);
}

/** The issues that pull request texts say they close or are part of. Only the numbers: other people can write that text. */
export function issues(bodies) {
  const found = new Set();
  for (const body of bodies) {
    for (const [, number] of (body ?? "").matchAll(/\b(?:part of|close[sd]?|fix(?:e[sd])?|resolve[sd]?):?\s+#(\d+)\b/gi)) found.add(Number(number));
  }
  return [...found].sort((a, b) => a - b);
}

/**
 * Why a plan from plan.mjs cannot be used. That job runs the branch's release
 * config, so nothing in the plan is taken on trust. `tip` is the branch now.
 */
export function planProblems(plan, tip) {
  const found = [];
  if (typeof plan?.version !== "string" || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(plan.version)) {
    found.push("The plan has no version of the form X.Y.Z.");
  }
  if (plan?.base !== tip) found.push("The branch moved after its version was worked out. Run this again.");
  return found;
}

export function nextPatch(version) {
  const [major, minor, patch] = version.split(".").map(Number);
  return `${major}.${minor}.${patch + 1}`;
}

/** Commits the version and its changelog section on top of HEAD and returns the new SHA. */
export function commitVersion(git, root, config, version, notes, date = new Date().toISOString().slice(0, 10)) {
  const files = [...setVersion(root, config, version), writeChangelog(root, version, date, notes)];
  git("add", "--", ...files);
  // Not `feat`: this commit is on top of the last release's work, so it would
  // count towards the release after this one.
  git("commit", "-q", "-m", `chore(release): ${version}`);
  return git("rev-parse", "HEAD");
}
