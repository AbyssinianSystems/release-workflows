// SPDX-License-Identifier: GPL-3.0-or-later
import assert from "node:assert/strict";
import { test } from "node:test";
import { ciProblems as problems } from "./check-ci.mjs";

const CHECKS = ["check (windows-latest)", "check (ubuntu-24.04)"];
const [windows, linux] = CHECKS;
const ciProblems = (checks, runs) => problems(checks, runs, [1]);
const run = (name, change) => ({
  name, app: { slug: "github-actions" }, check_suite: { id: 1 }, status: "completed", conclusion: "success", started_at: "2027-01-02T00:00:00Z", html_url: "u", ...change,
});

test("a release needs every CI job to have passed on its commit", () => {
  assert.deepEqual(ciProblems(CHECKS, [run(windows), run(linux)]), []);
  assert.equal(ciProblems(CHECKS, []).length, 2);
  assert.match(ciProblems(CHECKS, [run(linux)]).join(), /there is no `check \(windows-latest\)`/);
  assert.match(ciProblems(CHECKS, [run(windows), run(linux, { app: { slug: "other" } })]).join(), /has not run/);
  assert.match(ciProblems(CHECKS, [run(windows), run(linux, { status: "in_progress", conclusion: null })]).join(), /still running/);
  assert.match(ciProblems(CHECKS, [run(windows, { conclusion: "failure" }), run(linux)]).join(), /did not pass on this commit \(failure\)/);
});

test("the newest run counts", () => {
  const later = { started_at: "2027-01-02T01:00:00Z" };
  assert.deepEqual(ciProblems(CHECKS, [run(windows), run(linux, { conclusion: "failure" }), run(linux, later)]), []);
  assert.match(ciProblems(CHECKS, [run(windows), run(linux), run(linux, { ...later, conclusion: "failure" })]).join(), /failure/);
});

test("the CI of a merge up's pull request does not count", () => {
  const merged = { started_at: "2027-01-02T01:00:00Z", check_suite: { id: 2 } };
  assert.deepEqual(ciProblems(CHECKS, [run(windows), run(linux), run(linux, { ...merged, conclusion: "failure" })]), []);
  assert.match(ciProblems(CHECKS, [run(windows), run(linux, { conclusion: "failure" }), run(linux, merged)]).join(), /failure/);
  assert.match(ciProblems(CHECKS, [run(windows), run(linux, merged)]).join(), /has not run/);
});
