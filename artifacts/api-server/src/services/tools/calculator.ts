import { ToolHandlerError, type AssistantTool } from "./types";

type CalculatorOperation = "add" | "subtract" | "multiply" | "divide";

type CalculatorInput = {
  operation: CalculatorOperation;
  left: number;
  right: number;
};

const operations = new Set<CalculatorOperation>([
  "add",
  "subtract",
  "multiply",
  "divide",
]);
const MAX_ABSOLUTE_OPERAND = 1_000_000_000_000;

function parseCalculatorInput(input: unknown): CalculatorInput {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error("Expected calculator arguments as an object.");
  }

  const value = input as Record<string, unknown>;
  if (
    Object.getPrototypeOf(value) !== Object.prototype &&
    Object.getPrototypeOf(value) !== null
  ) {
    throw new Error("Calculator arguments must be a plain object.");
  }
  const allowedKeys = new Set(["operation", "left", "right"]);
  if (Object.keys(value).some((key) => !allowedKeys.has(key))) {
    throw new Error("Calculator arguments contain an unsupported field.");
  }

  if (typeof value.operation !== "string" || !operations.has(value.operation as CalculatorOperation)) {
    throw new Error("Calculator operation is invalid.");
  }
  if (
    typeof value.left !== "number" ||
    typeof value.right !== "number" ||
    !Number.isFinite(value.left) ||
    !Number.isFinite(value.right) ||
    Math.abs(value.left) > MAX_ABSOLUTE_OPERAND ||
    Math.abs(value.right) > MAX_ABSOLUTE_OPERAND
  ) {
    throw new Error("Calculator operands must be finite numbers.");
  }

  return {
    operation: value.operation as CalculatorOperation,
    left: value.left,
    right: value.right,
  };
}

export const calculatorTool: AssistantTool<CalculatorInput> = {
  name: "calculator",
  description:
    "Perform one deterministic arithmetic operation with two numbers. Use this for addition, subtraction, multiplication, or division.",
  inputSchema: {
    description: "A calculator operation and two finite numeric operands.",
    jsonSchema: {
      type: "object",
      properties: {
        operation: { type: "string", enum: ["add", "subtract", "multiply", "divide"] },
        left: { type: "number" },
        right: { type: "number" },
      },
      required: ["operation", "left", "right"],
      additionalProperties: false,
    },
    parse: parseCalculatorInput,
  },
  permission: "safe",
  execute({ operation, left, right }) {
    if (operation === "divide" && right === 0) {
      throw new ToolHandlerError("division_by_zero", "Calculator cannot divide by zero.");
    }

    const result =
      operation === "add"
        ? left + right
        : operation === "subtract"
          ? left - right
          : operation === "multiply"
            ? left * right
            : left / right;

    if (!Number.isFinite(result)) {
      throw new ToolHandlerError(
        "execution_failed",
        "Calculator result is outside the supported numeric range.",
      );
    }

    return { operation, left, right, result };
  },
};
