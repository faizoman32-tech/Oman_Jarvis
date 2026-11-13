import type { AssistantTool } from "./types";

type CurrentTimeInput = Record<string, never>;

const emptyInputSchema = {
  description: "This tool does not require any input.",
  jsonSchema: {
    type: "object",
    properties: {},
    additionalProperties: false,
  },
  parse(input: unknown): CurrentTimeInput {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      throw new Error("Expected an empty object.");
    }

    if (Object.keys(input).length > 0) {
      throw new Error("This tool does not accept arguments.");
    }

    return {};
  },
};

export const getCurrentTimeTool: AssistantTool<CurrentTimeInput> = {
  name: "get_current_time",
  description:
    "Get the current date and time for Oman in the Asia/Dubai timezone. Use this whenever the user asks what time or date it is.",
  inputSchema: emptyInputSchema,
  permission: "safe",
  execute: () => {
    const now = new Date();
    return {
      timezone: "Asia/Dubai",
      formatted: new Intl.DateTimeFormat("en-AE", {
        dateStyle: "full",
        timeStyle: "long",
        timeZone: "Asia/Dubai",
      }).format(now),
      iso: now.toISOString(),
    };
  },
};