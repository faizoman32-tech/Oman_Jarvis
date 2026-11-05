import { strict as assert } from "node:assert";
import { afterEach, describe, it } from "node:test";
import { eq } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { approvalsTable, db } from "@workspace/db";
import { ApprovalService } from "./index";

const ids: string[] = [];
afterEach(async () => {
  for (const id of ids.splice(0)) await db.delete(approvalsTable).where(eq(approvalsTable.id, id));
});

async function pending(service: ApprovalService) {
  const approval = await service.create({
    traceId: randomUUID(), toolName: "test_confirmation_action",
    permission: "confirmation_required", validatedInput: { value: 1 },
    preview: { title: "Test", summary: "Safe test action" }, continuation: {},
  });
  ids.push(approval.id);
  return approval;
}

describe("ApprovalService", () => {
  it("expires server-side and cannot be claimed or replayed", async () => {
    let time = new Date("2026-01-01T00:00:00.000Z");
    const service = new ApprovalService(() => time);
    const approval = await pending(service);
    assert(approval.expiresAt > time);
    time = new Date(approval.expiresAt.getTime() + 1);
    await assert.rejects(service.claim(approval.id), /not pending/);
    await assert.rejects(service.claim(approval.id), /not pending/);
    const [row] = await db.select().from(approvalsTable).where(eq(approvalsTable.id, approval.id));
    assert.equal(row?.status, "expired");
  });

  it("atomically permits only one concurrent claim", async () => {
    const service = new ApprovalService();
    const approval = await pending(service);
    const attempts = await Promise.allSettled([service.claim(approval.id), service.claim(approval.id)]);
    assert.equal(attempts.filter((attempt) => attempt.status === "fulfilled").length, 1);
    assert.equal(attempts.filter((attempt) => attempt.status === "rejected").length, 1);
    const [row] = await db.select().from(approvalsTable).where(eq(approvalsTable.id, approval.id));
    assert.equal(row?.status, "executing");
  });
});
