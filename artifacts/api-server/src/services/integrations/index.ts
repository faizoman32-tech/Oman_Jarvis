export interface IntegrationRegistry {
  listConnected(): string[];
}

export class EmptyIntegrationRegistry implements IntegrationRegistry {
  listConnected(): string[] {
    return [];
  }
}

export function createIntegrationRegistry(): IntegrationRegistry {
  return new EmptyIntegrationRegistry();
}