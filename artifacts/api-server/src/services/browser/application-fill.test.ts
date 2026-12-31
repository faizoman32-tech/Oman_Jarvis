import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { browserAutomationService, type BrowserTypeInput } from "./service";
import { browserFillApplicationTool, parseApplicationFill } from "./tools";

const input = {
  sessionId: "123e4567-e89b-42d3-a456-426614174000",
  expectedUrl: "https://example.com/apply",
  fields: [
    { selector: "#name", label: "Name", text: "Oman" },
    { selector: "#city", label: "City", text: "Dubai" },
  ],
};

test("application batch fills fields without submitting", async () => {
  const calls: string[] = [];
  const typeMock = mock.method(browserAutomationService, "type", async (_owner: string, field: BrowserTypeInput) => {
    calls.push(field.label);
    return {} as never;
  });
  try {
    const result = await browserFillApplicationTool.execute(parseApplicationFill(input), { scope: { clientOwnerKey: "local" } } as never);
    assert.deepEqual(calls, ["Name", "City"]);
    assert.deepEqual(result, { completed: ["Name", "City"], submitted: false });
  } finally { typeMock.mock.restore(); }
});

test("application batch reports partial completion", async () => {
  const typeMock = mock.method(browserAutomationService, "type", async (_owner: string, field: BrowserTypeInput) => {
    if (field.label === "City") throw new Error("Field changed");
    return {} as never;
  });
  try {
    const result = await browserFillApplicationTool.execute(parseApplicationFill(input), { scope: { clientOwnerKey: "local" } } as never);
    assert.deepEqual(result, { completed: ["Name"], stoppedAt: "City", message: "The remaining fields were not filled. Read the page again before continuing." });
  } finally { typeMock.mock.restore(); }
});
