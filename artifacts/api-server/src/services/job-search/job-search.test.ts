import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { jobSearchQuery } from "./index";

test("recognizes job searches and commands", () => {
  assert.equal(jobSearchQuery("/jobs accountant Dubai"), "accountant Dubai");
  assert.equal(jobSearchQuery("/jobs"), "typing centre jobs Dubai");
  assert.equal(jobSearchQuery("check cuurent job availabltiy of typins t in dubai"), "check cuurent job availabltiy of typins t in dubai");
  assert.equal(jobSearchQuery("hello Jarvis"), undefined);
});
