import { test } from "node:test";
import assert from "node:assert/strict";
import { parseReminder, nextDaily } from "./index";

test("Dubai reminders use the next requested time", () => {
  const now = new Date("2026-12-31T05:00:00Z");
  const parsed = parseReminder("remind me shower at 10 am", now, "Asia/Dubai");
  assert.equal(parsed?.task, "shower");
  assert.equal(parseReminder("Remind me to shower at 10:00 a.m.", now, "Asia/Dubai")?.dueAt, "2026-12-31T06:00:00.000Z");
  assert.equal(parseReminder("Remind me at 10 am to shower", now, "Asia/Dubai")?.task, "shower");
  assert.equal(parseReminder("Remind me to shower at ten in the morning.", now, "Asia/Dubai")?.dueAt, "2026-12-31T06:00:00.000Z");
  assert.equal(parsed?.dueAt, "2026-12-31T06:00:00.000Z");
  assert.equal(parseReminder("remind me to shower at 10 am", new Date("2026-12-31T07:00:00Z"), "Asia/Dubai")?.dueAt, "2027-01-01T06:00:00.000Z");
  assert.equal(parseReminder("remind me to shower at 10 am daily", now, "Asia/Dubai")?.repeat, "daily");
  assert.equal(nextDaily(new Date("2026-12-31T06:00:00Z"), "Asia/Dubai").toISOString(), "2027-01-01T06:00:00.000Z");
  assert.equal(parseReminder("remind me to shower at 25:90", now, "Asia/Dubai"), undefined);
});
