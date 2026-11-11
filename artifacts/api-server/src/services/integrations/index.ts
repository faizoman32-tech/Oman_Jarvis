export interface IntegrationRegistry {
  listConnected(): string[];
}

/** Integrations currently running in this process (e.g. "telegram"). */
const connected = new Set<string>();

export function setIntegrationConnected(name: string, isConnected: boolean): void {
  if (isConnected) connected.add(name);
  else connected.delete(name);
}

export class EmptyIntegrationRegistry implements IntegrationRegistry {
  listConnected(): string[] {
    return [];
  }
}

class LiveIntegrationRegistry implements IntegrationRegistry {
  listConnected(): string[] {
    return [...connected].sort();
  }
}

export function createIntegrationRegistry(): IntegrationRegistry {
  return new LiveIntegrationRegistry();
}
