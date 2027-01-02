import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AIProvider } from "../ai/types";

test("coding agent previews, applies, detects edits and runs project checks", async () => {
  const dir = await mkdtemp(join(tmpdir(), "jarvis-agent-"));
  const oldWorkspace = process.env.JARVIS_WORKSPACE_DIR;
  const oldBylaws = process.env.JARVIS_BYLAWS_FILE;
  process.env.JARVIS_WORKSPACE_DIR = dir;
  process.env.JARVIS_BYLAWS_FILE = join(dir, "bylaws.json");
  try {
    const workspace = await import("../workspace");
    const agent = await import("./index");
    await workspace.saveProjectFile("src/app.ts", "export const value = 1;");
    await workspace.saveProjectFile("package.json", JSON.stringify({ scripts: { test: "node --version" } }));
    let calls = 0;
    const provider: AIProvider = {
      id: "test", model: "test",
      async complete(messages) {
        calls++;
        if (calls % 2 === 1) return { content: JSON.stringify({ summary: "Update", files: ["src/app.ts", "src/new.ts"] }), toolCalls: [] };
        assert.match(messages[1]!.content!, /value = 1/);
        return { content: JSON.stringify({ summary: "Updated", changes: [
          { name: "src/app.ts", text: "export const value = 2;" },
          { name: "src/new.ts", text: "export const other = 3;" },
        ] }), toolCalls: [] };
      },
    };
    assert.equal(agent.isCodeFile("../outside.ts"), false);
    assert.equal(agent.isCodeFile(".env"), false);
    const plan = await agent.generateCodingPlan("Update the example", provider);
    assert.equal(await workspace.readProjectFile("src/app.ts"), "export const value = 1;");
    await workspace.saveProjectFile("src/app.ts", "changed");
    await assert.rejects(agent.applyCodingPlan(plan.id), /changed since/);
    await workspace.saveProjectFile("src/app.ts", "export const value = 1;");
    const revised = await agent.generateCodingPlan("Update the example", provider, "Check output");
    assert.deepEqual((await agent.applyCodingPlan(revised.id)).applied, ["src/app.ts", "src/new.ts"]);
    assert.equal(await workspace.readProjectFile("src/app.ts"), "export const value = 2;");
    await assert.rejects(agent.applyCodingPlan(revised.id), /expired/);
    assert.deepEqual(await agent.availableChecks(), ["test"]);
    const result = await agent.runCodingCheck("test");
    assert.equal(result.exitCode, 0);
    assert.match(result.output, /v\d+/);
    await assert.rejects(agent.runCodingCheck("unknown"));
    await workspace.saveProjectFile("package.json", JSON.stringify({ scripts: { start: 'node -e "setInterval(() => {}, 1000)"' } }));
    assert.deepEqual(await agent.availableAppScripts(), ["start"]);
    await agent.startCodingApp("start");
    assert.equal(agent.codingAppStatus().state, "running");
    await agent.stopCodingApp();
    assert.equal(agent.codingAppStatus().state, "exited");
  } finally {
    if (oldWorkspace === undefined) delete process.env.JARVIS_WORKSPACE_DIR; else process.env.JARVIS_WORKSPACE_DIR = oldWorkspace;
    if (oldBylaws === undefined) delete process.env.JARVIS_BYLAWS_FILE; else process.env.JARVIS_BYLAWS_FILE = oldBylaws;
    await rm(dir, { recursive: true, force: true });
  }
});
