import { ToolHandlerError, type AssistantTool } from "./types";
import { resolve, relative, basename, dirname } from "node:path";
import { existsSync } from "node:fs";
import { readFile, writeFile, mkdir, stat, readdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = resolve(__filename, "..");

// This module runs both from src/ (tests via tsx) and from the esbuild bundle in dist/,
// so a fixed number of ".." segments resolves to different folders. Locate the
// workspace root by its pnpm-workspace.yaml marker instead.
function findWorkspaceRoot(start: string): string {
  let current = start;
  while (!existsSync(resolve(current, "pnpm-workspace.yaml"))) {
    const parent = dirname(current);
    if (parent === current) {
      throw new Error("Could not locate the workspace root for the file sandbox.");
    }
    current = parent;
  }
  return current;
}

export const SANDBOX_DIR = resolve(findWorkspaceRoot(__dirname), "artifacts", "jarvis-sandbox");

/** Largest file the read operation will load; bigger files are refused, not truncated. */
export const MAX_READ_BYTES = 1_000_000;

// OS error messages contain absolute paths on this machine; report only the code.
function osErrorCode(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  return typeof code === "string" ? code : "unknown error";
}

async function ensureSandbox(): Promise<void> {
  try {
    await stat(SANDBOX_DIR);
  } catch {
    await mkdir(SANDBOX_DIR, { recursive: true });
  }
}

function resolveSandboxPath(path: string): string {
  const normalized = path.replace(/\\/g, "/").replace(/\/+/g, "/").replace(/^\.\//, "");
  
  if (normalized.startsWith("/")) {
    throw new ToolHandlerError("permission_denied", "Access to paths outside the sandbox is not allowed.");
  }
  if (/^[a-zA-Z]:/.test(normalized)) {
    throw new ToolHandlerError("permission_denied", "Access to paths outside the sandbox is not allowed.");
  }
  
  const resolved = resolve(SANDBOX_DIR, normalized);
  const relativePath = relative(SANDBOX_DIR, resolved);
  if (relativePath.startsWith("..") || relativePath === "") {
    throw new ToolHandlerError("permission_denied", "Access to paths outside the sandbox is not allowed.");
  }
  return resolved;
}

type FileOperationType = "read" | "write" | "list" | "delete";

type FileOpsInput =
  | { operation: "read"; path: string; encoding?: string }
  | { operation: "write"; path: string; content: string; encoding?: string; createDirs?: boolean }
  | { operation: "list"; path?: string }
  | { operation: "delete"; path: string };

function parseFileOpsInput(input: unknown): FileOpsInput {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("Expected file operation arguments as an object.");
  }

  const value = input as Record<string, unknown>;
  if (
    Object.getPrototypeOf(value) !== Object.prototype &&
    Object.getPrototypeOf(value) !== null
  ) {
    throw new Error("File operation arguments must be a plain object.");
  }
  const allowedKeys = new Set(["operation", "path", "content", "encoding", "createDirs"]);
  if (Object.keys(value).some((key) => !allowedKeys.has(key))) {
    throw new Error("File operation arguments contain an unsupported field.");
  }

  if (typeof value.operation !== "string") {
    throw new Error("Operation is required and must be a string.");
  }

  const operation = value.operation as FileOperationType;
  const validOperations: FileOperationType[] = ["read", "write", "list", "delete"];
  if (!validOperations.includes(operation)) {
    throw new Error(`Invalid operation. Must be one of: ${validOperations.join(", ")}.`);
  }

  if (operation === "list") {
    return {
      operation: "list",
      path: typeof value.path === "string" ? value.path : undefined,
    };
  }

  if (typeof value.path !== "string" || value.path.trim().length === 0) {
    throw new Error("Path is required for this operation.");
  }

  const encoding = typeof value.encoding === "string" ? value.encoding : "utf-8";
  const validEncodings = ["utf-8", "utf8", "ascii", "latin1", "base64", "hex"];
  if (!validEncodings.includes(encoding.toLowerCase())) {
    throw new Error(`Unsupported encoding. Must be one of: ${validEncodings.join(", ")}.`);
  }

  if (operation === "read") {
    return { operation: "read", path: value.path.trim(), encoding: encoding.toLowerCase() };
  }

  if (operation === "delete") {
    return { operation: "delete", path: value.path.trim() };
  }

  if (operation === "write") {
    if (typeof value.content !== "string") {
      throw new Error("Content is required for write operation and must be a string.");
    }
    const createDirs = value.createDirs !== false;
    return { operation: "write", path: value.path.trim(), content: value.content, encoding: encoding.toLowerCase(), createDirs };
  }

  throw new Error("Invalid file operation.");
}

interface FileReadResult {
  path: string;
  content: string;
  size: number;
}

interface FileWriteResult {
  path: string;
  size: number;
  created: boolean;
}

interface FileListResult {
  path: string;
  entries: Array<{
    name: string;
    type: "file" | "directory";
    size?: number;
    modified?: string;
  }>;
}

interface FileDeleteResult {
  path: string;
  deleted: boolean;
}

export const fileOpsTool: AssistantTool<FileOpsInput, FileReadResult | FileWriteResult | FileListResult | FileDeleteResult> = {
  name: "file_ops",
  description:
    "Perform sandboxed file operations (read, write, list, delete) within the Jarvis workspace sandbox directory. Use for reading project files, writing code snippets, creating notes, or managing local files safely.",
  inputSchema: {
    description: "A file operation to perform within the sandbox.",
    jsonSchema: {
      type: "object",
      properties: {
        operation: {
          type: "string",
          enum: ["read", "write", "list", "delete"],
          description: "The file operation to perform.",
        },
        path: {
          type: "string",
          description: "Relative path within the sandbox (e.g., 'notes/todo.md', 'scripts/analyze.py'). Not required for list operation.",
        },
        content: {
          type: "string",
          description: "Content to write (required for write operation).",
        },
        encoding: {
          type: "string",
          enum: ["utf-8", "utf8", "ascii", "latin1", "base64", "hex"],
          description: "Text encoding (default: utf-8).",
        },
        createDirs: {
          type: "boolean",
          description: "Create parent directories if they don't exist (default: true for write).",
        },
      },
      required: ["operation"],
      additionalProperties: false,
    },
    parse: parseFileOpsInput,
  },
  permission: "confirmation_required",
  timeoutMs: 10_000,
  approvalPreview: (input) => {
    const op = input.operation;
    const path = input.path ?? ".";
    const safePath = basename(path) || path;
    switch (op) {
      case "read":
        return { title: `Read file: ${safePath}`, summary: `Read the contents of "${path}" from the sandbox.` };
      case "write":
        return { title: `Write file: ${safePath}`, summary: `Write ${input.content.length} characters to "${path}" in the sandbox.` };
      case "list":
        return { title: `List directory: ${safePath}`, summary: `List files and directories in "${path || "sandbox root"}"` };
      case "delete":
        return { title: `Delete: ${safePath}`, summary: `Delete "${path}" from the sandbox.` };
    }
  },
  async execute(input) {
    await ensureSandbox();

    if (input.operation === "read") {
      const filePath = resolveSandboxPath(input.path);
      let content: string;
      try {
        const info = await stat(filePath);
        if (!info.isFile()) {
          throw new ToolHandlerError("execution_failed", `Not a file: ${input.path}`);
        }
        if (info.size > MAX_READ_BYTES) {
          throw new ToolHandlerError(
            "execution_failed",
            `File is too large to read (${info.size} bytes; the limit is ${MAX_READ_BYTES} bytes).`,
          );
        }
        if (input.encoding === "base64" || input.encoding === "hex") {
          const buffer = await readFile(filePath);
          content = input.encoding === "base64" ? buffer.toString("base64") : buffer.toString("hex");
        } else {
          content = await readFile(filePath, input.encoding as BufferEncoding);
        }
        const stats = await stat(filePath);
        return { path: input.path, content, size: stats.size };
      } catch (error) {
        if (error instanceof ToolHandlerError) throw error;
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          throw new ToolHandlerError("execution_failed", `File not found: ${input.path}`);
        }
        throw new ToolHandlerError("execution_failed", `Failed to read file (${osErrorCode(error)}).`);
      }
    }

    if (input.operation === "write") {
      const filePath = resolveSandboxPath(input.path);
      if (input.createDirs) {
        const dir = resolve(filePath, "..");
        await mkdir(dir, { recursive: true });
      }
      let buffer: Buffer;
      if (input.encoding === "base64") {
        buffer = Buffer.from(input.content, "base64");
      } else if (input.encoding === "hex") {
        buffer = Buffer.from(input.content, "hex");
      } else {
        buffer = Buffer.from(input.content, input.encoding as BufferEncoding);
      }
      let existed = true;
      try {
        await stat(filePath);
      } catch {
        // file doesn't exist
        existed = false;
      }
      await writeFile(filePath, buffer);
      return { path: input.path, size: buffer.length, created: !existed };
    }

    if (input.operation === "list") {
      const dirPath = input.path ? resolveSandboxPath(input.path) : SANDBOX_DIR;
      try {
        const entries = await readdir(dirPath, { withFileTypes: true });
        const results = await Promise.all(
          entries.map(async (entry): Promise<{ name: string; type: "file" | "directory"; size?: number; modified?: string }> => {
            const entryPath = resolve(dirPath, entry.name);
            let size: number | undefined;
            let modified: string | undefined;
            if (entry.isFile()) {
              try {
                const stats = await stat(entryPath);
                size = stats.size;
                modified = stats.mtime.toISOString();
              } catch {
                // ignore
              }
            }
            return {
              name: entry.name,
              type: entry.isDirectory() ? "directory" : "file",
              size,
              modified,
            };
          })
        );
        return { path: input.path ?? ".", entries: results };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          throw new ToolHandlerError("execution_failed", `Directory not found: ${input.path ?? "."}`);
        }
        throw new ToolHandlerError("execution_failed", `Failed to list directory (${osErrorCode(error)}).`);
      }
    }

    if (input.operation === "delete") {
      const filePath = resolveSandboxPath(input.path);
      try {
        await stat(filePath);
      } catch {
        throw new ToolHandlerError("execution_failed", `Path not found: ${input.path}`);
      }
      // Note: We don't implement recursive delete for safety
      const { unlink, rmdir } = await import("node:fs/promises");
      try {
        await unlink(filePath);
        return { path: input.path, deleted: true };
      } catch {
        try {
          await rmdir(filePath);
          return { path: input.path, deleted: true };
        } catch (error) {
          throw new ToolHandlerError("execution_failed", `Failed to delete (${osErrorCode(error)}).`);
        }
      }
    }

    throw new ToolHandlerError("invalid_arguments", "Unknown operation");
  },
};