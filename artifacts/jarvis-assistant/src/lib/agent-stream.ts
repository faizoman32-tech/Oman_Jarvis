export type RunStepStatus = 'running' | 'completed' | 'failed' | 'awaiting_approval' | 'skipped';

export type RunStep = {
  id: string;
  toolName: string;
  status: RunStepStatus;
  errorCode?: string;
};

export type StreamApproval = {
  id: string;
  toolName: string;
  title: string;
  summary: string;
  expiresAt: string;
};

export type AgentStreamEvent =
  | { event: 'run'; data: { runId: string; status: string; replayed?: boolean } }
  | { event: 'delta'; data: { text: string } }
  | { event: 'reset'; data: Record<string, never> }
  | { event: 'step'; data: { step: RunStep } }
  | { event: 'approval'; data: { runId: string; approval: StreamApproval } }
  | { event: 'done'; data: { runId: string; reply: string } }
  | { event: 'cancelled'; data: { runId: string } }
  | { event: 'error'; data: { runId?: string; status: number; error: string } };

export class AgentStreamError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'AgentStreamError';
  }
}

const KNOWN_EVENTS = new Set(['run', 'delta', 'reset', 'step', 'approval', 'done', 'cancelled', 'error']);

async function errorMessageFrom(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { error?: unknown };
    if (typeof body.error === 'string') return body.error;
  } catch {
    // Not JSON; fall through to the generic message.
  }
  if (response.status === 429) return 'Too many messages in a short time. Please wait a moment and try again.';
  return 'Jarvis could not complete that request. Please try again.';
}

/**
 * Sends a chat message to the streaming endpoint and reports each server event as
 * it arrives. Resolves when the stream ends; rejects for HTTP or network failures.
 */
export async function streamAgentChat(
  body: {
    message: string;
    history: Array<{ role: 'user' | 'assistant'; content: string }>;
    conversationId?: string;
    clientRequestId: string;
    language?: 'en' | 'ml';
  },
  signal: AbortSignal,
  onEvent: (event: AgentStreamEvent) => void,
): Promise<void> {
  let response: Response;
  try {
    response = await fetch('/api/chat/stream', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
      body: JSON.stringify(body),
      signal,
    });
  } catch (error) {
    if (signal.aborted) throw error;
    throw new AgentStreamError(0, 'Jarvis could not be reached. Check that the server is running and try again.');
  }
  if (!response.ok || !response.body) {
    throw new AgentStreamError(response.status, await errorMessageFrom(response));
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  for (;;) {
    let chunk: ReadableStreamReadResult<Uint8Array>;
    try {
      chunk = await reader.read();
    } catch (error) {
      if (signal.aborted) throw error;
      throw new AgentStreamError(0, 'The connection to Jarvis was interrupted. Please try again.');
    }
    if (chunk.value) buffer += decoder.decode(chunk.value, { stream: !chunk.done });
    let boundary = buffer.indexOf('\n\n');
    while (boundary !== -1) {
      const block = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      const name = /^event: (.+)$/m.exec(block)?.[1];
      const data = /^data: (.+)$/m.exec(block)?.[1];
      if (name && data && KNOWN_EVENTS.has(name)) {
        try {
          onEvent({ event: name, data: JSON.parse(data) } as AgentStreamEvent);
        } catch {
          // Ignore a malformed event rather than breaking the whole reply.
        }
      }
      boundary = buffer.indexOf('\n\n');
    }
    if (chunk.done) return;
  }
}

/** Adds or updates a step by id, keeping the order steps first appeared in. */
export function upsertStep(steps: RunStep[], step: RunStep): RunStep[] {
  const index = steps.findIndex((item) => item.id === step.id);
  if (index === -1) return [...steps, step];
  const next = [...steps];
  next[index] = { ...next[index], ...step };
  return next;
}

const TOOL_LABELS: Record<string, string> = {
  calculator: 'Calculator',
  get_current_time: 'Checking the time',
  remember_memory: 'Saving to memory',
  forget_memory: 'Removing from memory',
  web_search: 'Web search',
  file_ops: 'File',
};

const STATUS_LABELS: Record<RunStepStatus, string> = {
  running: 'working',
  completed: 'done',
  failed: 'failed',
  awaiting_approval: 'waiting for approval',
  skipped: 'skipped',
};

export function describeStep(step: RunStep): string {
  const tool = TOOL_LABELS[step.toolName] ?? step.toolName.replaceAll('_', ' ');
  return `${tool} · ${STATUS_LABELS[step.status]}`;
}

/** "4:05" style time left, or null once expired. */
export function timeLeft(expiresAt: string, now: number): string | null {
  const remaining = Math.floor((Date.parse(expiresAt) - now) / 1000);
  if (!Number.isFinite(remaining) || remaining <= 0) return null;
  return `${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, '0')}`;
}
