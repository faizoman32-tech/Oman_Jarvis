import { test, mock } from "node:test";
import assert from "node:assert/strict";
import { browserAutomationService } from "./service";
import { browserSelectOptionTool, browserUploadResumeTool } from "./tools";

const target = { sessionId: "123e4567-e89b-42d3-a456-426614174000", expectedUrl: "https://example.com/apply", selector: "#city", label: "City" };
test("dropdown and CV upload require confirmation", () => {
  assert.equal(browserSelectOptionTool.permission, "confirmation_required");
  assert.equal(browserUploadResumeTool.permission, "confirmation_required");
});
test("dropdown uses the requested owner and option", async () => {
  const selection = mock.method(browserAutomationService, "selectOption", async (owner: string, input: typeof target & { option: string }) => {
    assert.equal(owner, "local");
    assert.equal(input.option, "Dubai");
    return { selected: input.option } as never;
  });
  try {
    const result = await browserSelectOptionTool.execute({ ...target, option: "Dubai" }, { scope: { clientOwnerKey: "local" } } as never);
    assert.deepEqual(result, { selected: "Dubai" });
  } finally { selection.mock.restore(); }
});
