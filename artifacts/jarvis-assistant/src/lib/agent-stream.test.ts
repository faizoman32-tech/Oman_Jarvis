import { strict as assert } from 'node:assert';
import { afterEach, describe, it } from 'node:test';
import {
  AgentStreamError,
  describeStep,
  streamAgentChat,
  timeLeft,
  upsertStep,
  type AgentStreamEvent,
} from './agent-stream';

const originalFetch = globalThis.fetch;

function sseResponse(chunks: string[], status = 200): Response {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
        controller.close();
      },
    }),
    { status, headers: { 'Content-Type': 'text/event-stream' } },
  );
}

const body = { message: 'hi', history: [], clientRequestId: 'client-request-0001' };

describe('streamAgentChat', () => {
  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('posts to the streaming endpoint and reports events in order, across chunk boundaries', async () => {
    let request: { url: string; init?: RequestInit } | undefined;
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      request = { url: String(url), init };
      return sseResponse([
        'event: run\ndata: {"runId":"r1","status":"running"}\n\n: keep-alive\n\n',
        'event: delta\ndata: {"text":"Hel"}\n\nevent: del',
        'ta\ndata: {"text":"lo"}\n\nevent: step\ndata: {"step":{"id":"c1","toolName":"calculator","status":"completed"}}\n\n',
        'event: unknown\ndata: {}\n\nevent: done\ndata: {"runId":"r1","reply":"Hello"}\n\n',
      ]);
    }) as typeof fetch;

    const events: AgentStreamEvent[] = [];
    await streamAgentChat(body, new AbortController().signal, (event) => events.push(event));

    assert.equal(request?.url, '/api/chat/stream');
    assert.equal(request?.init?.method, 'POST');
    assert.deepEqual(JSON.parse(String(request?.init?.body)), body);
    assert.deepEqual(events.map((event) => event.event), ['run', 'delta', 'delta', 'step', 'done']);
    assert.deepEqual(events.at(-1), { event: 'done', data: { runId: 'r1', reply: 'Hello' } });
  });

  it('turns HTTP errors into readable messages', async () => {
    globalThis.fetch = (async () => Response.json({ error: 'Please send a valid message.' }, { status: 400 })) as typeof fetch;
    await assert.rejects(streamAgentChat(body, new AbortController().signal, () => undefined), (error: unknown) => {
      assert(error instanceof AgentStreamError);
      assert.equal(error.status, 400);
      assert.equal(error.message, 'Please send a valid message.');
      return true;
    });

    globalThis.fetch = (async () => new Response('busy', { status: 429 })) as typeof fetch;
    await assert.rejects(streamAgentChat(body, new AbortController().signal, () => undefined), /Too many messages/);

    globalThis.fetch = (async () => {
      throw new TypeError('fetch failed');
    }) as typeof fetch;
    await assert.rejects(streamAgentChat(body, new AbortController().signal, () => undefined), /could not be reached/);
  });

  it('lets an abort surface as an abort, not as a server error', async () => {
    const controller = new AbortController();
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      controller.abort();
      throw init?.signal?.reason ?? new DOMException('aborted', 'AbortError');
    }) as typeof fetch;
    await assert.rejects(streamAgentChat(body, controller.signal, () => undefined), (error: unknown) => !(error instanceof AgentStreamError));
  });
});

describe('step and approval helpers', () => {
  it('updates steps in place and keeps their order', () => {
    const steps = upsertStep(upsertStep([], { id: 'a', toolName: 'calculator', status: 'running' }), { id: 'b', toolName: 'web_search', status: 'running' });
    const updated = upsertStep(steps, { id: 'a', toolName: 'calculator', status: 'failed', errorCode: 'division_by_zero' });
    assert.deepEqual(updated.map((step) => [step.id, step.status]), [['a', 'failed'], ['b', 'running']]);
    assert.equal(describeStep(updated[0]!), 'Calculator · failed');
    assert.equal(describeStep({ id: 'x', toolName: 'some_new_tool', status: 'awaiting_approval' }), 'some new tool · waiting for approval');
  });

  it('formats the approval countdown and reports expiry', () => {
    const now = Date.parse('2026-11-05T10:00:00Z');
    assert.equal(timeLeft('2026-11-05T10:04:05Z', now), '4:05');
    assert.equal(timeLeft('2026-11-05T10:00:00Z', now), null);
    assert.equal(timeLeft('not a date', now), null);
  });
});
