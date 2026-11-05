import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import {
  PersistentMemoryStore,
  MemoryInputError,
} from "./index";

describe("PersistentMemoryStore Unit Tests", () => {
  it("rejects sensitive memory content containing API keys or passwords", async () => {
    const memoryStore = new PersistentMemoryStore("test-owner");

    await assert.rejects(
      async () => {
        await memoryStore.create({
          content: "My secret API key is sk_live_1234567890abcdef123456",
        });
      },
      (error: unknown) => {
        assert(error instanceof MemoryInputError);
        assert.match(error.message, /passwords, keys, tokens, or other credentials/);
        return true;
      },
    );

    await assert.rejects(
      async () => {
        await memoryStore.create({
          content: "My admin password is SecretPassword123!",
        });
      },
      (error: unknown) => {
        assert(error instanceof MemoryInputError);
        assert.match(error.message, /passwords, keys, tokens, or other credentials/);
        return true;
      },
    );
  });
});
