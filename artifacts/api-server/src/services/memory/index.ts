export type MemoryEntry = {
  category: "tool_observation";
  summary: string;
};

export interface MemoryStore {
  getContext(): Promise<string[]>;
  remember(entry: MemoryEntry): Promise<void>;
}

export class RequestMemoryStore implements MemoryStore {
  private readonly entries: string[] = [];

  async getContext(): Promise<string[]> {
    return [...this.entries];
  }

  async remember(entry: MemoryEntry): Promise<void> {
    this.entries.push(entry.summary.slice(0, 240));
  }
}

export function createRequestMemoryStore(): MemoryStore {
  return new RequestMemoryStore();
}