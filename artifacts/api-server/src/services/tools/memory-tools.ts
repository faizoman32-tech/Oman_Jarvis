import {
  MemoryInputError,
  type PersistentMemoryStore,
} from "../memory";
import type { AssistantTool } from "./types";

type RememberMemoryInput = {
  content: string;
  category?: string;
  projectContext?: string;
  importance?: number;
};

type ForgetMemoryInput = {
  query?: string;
  memoryId?: string;
};

function asObject(input: unknown): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("Expected an object.");
  }
  return input as Record<string, unknown>;
}

const rememberInputSchema = {
  description: "A useful fact, preference, goal, project detail, or instruction.",
  jsonSchema: {
    type: "object",
    properties: {
      content: {
        type: "string",
        minLength: 1,
        maxLength: 4000,
        description: "The single memory to save, written clearly and concisely.",
      },
      category: {
        type: "string",
        maxLength: 64,
        description:
          "A flexible category such as Personal, Preference, Goal, Project, Work, Learning, Workflow, or Other.",
      },
      projectContext: {
        type: "string",
        maxLength: 160,
        description: "Optional project or context this memory belongs to.",
      },
      importance: {
        type: "integer",
        minimum: 1,
        maximum: 5,
        description: "Importance from 1 (low) to 5 (critical). Default is 3.",
      },
    },
    required: ["content"],
    additionalProperties: false,
  },
  parse(input: unknown): RememberMemoryInput {
    const value = asObject(input);
    if (typeof value.content !== "string") {
      throw new Error("Memory content is required.");
    }
    return {
      content: value.content,
      category: typeof value.category === "string" ? value.category : undefined,
      projectContext:
        typeof value.projectContext === "string"
          ? value.projectContext
          : undefined,
      importance:
        typeof value.importance === "number" ? value.importance : undefined,
    };
  },
};

const forgetInputSchema = {
  description: "The memory to remove, identified by its ID or a clear description.",
  jsonSchema: {
    type: "object",
    properties: {
      query: {
        type: "string",
        maxLength: 4000,
        description: "A clear description of the memory to forget.",
      },
      memoryId: {
        type: "string",
        description: "The exact memory ID when available.",
      },
    },
    additionalProperties: false,
  },
  parse(input: unknown): ForgetMemoryInput {
    const value = asObject(input);
    const query = typeof value.query === "string" ? value.query.trim() : "";
    const memoryId =
      typeof value.memoryId === "string" ? value.memoryId.trim() : "";
    if (!query && !memoryId) {
      throw new Error("A memory description or ID is required.");
    }
    if (memoryId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(memoryId)) {
      throw new Error("Memory ID must be a memory's exact ID.");
    }
    return {
      query: query || undefined,
      memoryId: memoryId || undefined,
    };
  },
};

function memoryFailure(error: unknown): { ok: false; error: string } {
  if (error instanceof MemoryInputError) {
    return { ok: false, error: error.message };
  }
  return {
    ok: false,
    error: "Memory storage is unavailable right now. Nothing was changed.",
  };
}

export const rememberMemoryTool: AssistantTool<RememberMemoryInput> = {
  name: "remember_memory",
  description:
    "Save a long-term personal memory only when the user explicitly asks Jarvis to remember, save, keep in mind, or not forget something. Never save credentials or secrets.",
  inputSchema: rememberInputSchema,
  permission: "safe",
  async execute(input, context) {
    const memory: PersistentMemoryStore | undefined = context.memory;
    if (!memory) {
      return { ok: false, error: "Long-term memory is not available." };
    }
    try {
      const { memory: saved, created } = await memory.remember({ ...input, source: "tool:remember_memory" });
      return {
        ok: true,
        message: created ? "Memory saved." : "This was already remembered; no duplicate was created.",
        memory: {
          id: saved.id,
          content: saved.content,
          category: saved.category,
          projectContext: saved.projectContext,
          importance: saved.importance,
        },
      };
    } catch (error) {
      return memoryFailure(error);
    }
  },
};

export const forgetMemoryTool: AssistantTool<ForgetMemoryInput> = {
  name: "forget_memory",
  description:
    "Remove one long-term personal memory only when the user explicitly asks Jarvis to forget or remove it. A description deletes only when exactly one memory clearly matches; otherwise the result lists candidates with their IDs, and you should ask the user which one before calling again with memoryId.",
  inputSchema: forgetInputSchema,
  permission: "safe",
  async execute(input, context) {
    const memory: PersistentMemoryStore | undefined = context.memory;
    if (!memory) {
      return { ok: false, error: "Long-term memory is not available." };
    }
    try {
      const decision = await memory.forget(input.query ?? "", input.memoryId);
      if (decision.status === "match") {
        return {
          ok: true,
          message: "Memory removed.",
          memory: {
            id: decision.memory.id,
            content: decision.memory.content,
            category: decision.memory.category,
          },
        };
      }
      if (decision.status === "ambiguous") {
        return {
          ok: false,
          message: "More than one memory could match, so nothing was deleted. Ask the user which one to forget.",
          candidates: decision.candidates.map((candidate) => ({
            id: candidate.id,
            content: candidate.content,
            category: candidate.category,
          })),
        };
      }
      return {
        ok: false,
        message: "No matching memory was found. Nothing was changed.",
      };
    } catch (error) {
      return memoryFailure(error);
    }
  },
};