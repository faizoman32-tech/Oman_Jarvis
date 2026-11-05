import type { AssistantTool } from "./types";

/**
 * Registered only for the explicit local Phase 4 browser verification mode.
 * It has no input and no external side effect.
 */
export const developmentConfirmationTestTool: AssistantTool<{}, { executed: true }> = {
  name: "test_confirmation_action",
  description: "Deterministic local confirmation test action.",
  permission: "confirmation_required",
  approvalPreview: () => ({
    title: "Run test action",
    summary: "Run the deterministic local confirmation action.",
  }),
  inputSchema: {
    description: "No input.",
    jsonSchema: { type: "object", properties: {}, additionalProperties: false },
    parse: (input) => {
      if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).length !== 0) {
        throw new Error("No input is accepted.");
      }
      return {};
    },
  },
  execute: () => ({ executed: true }),
};
