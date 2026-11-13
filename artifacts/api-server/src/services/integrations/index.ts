export interface IntegrationRegistry {
  listConnected(): string[];
}

/** Integrations currently running in this process (e.g. "telegram"). */
const connected = new Set<string>();

export function setIntegrationConnected(name: string, isConnected: boolean): void {
  if (isConnected) connected.add(name);
  else connected.delete(name);
}

/** What happened when Jarvis messaged the owner on a channel (e.g. Telegram). */
export type OwnerNotificationResult = {
  delivered: number;
  failed: number;
  /** The channel's own ids for the delivered messages: proof that they were accepted. */
  messageIds: number[];
  /** Safe description of the last failure; never contains credentials. */
  error?: string;
};
export type OwnerNotifier = (text: string) => Promise<OwnerNotificationResult>;

let ownerNotifier: OwnerNotifier | undefined;

/** Set by a running channel (Telegram) so tools can notify the owner; cleared when it stops. */
export function setOwnerNotifier(notifier: OwnerNotifier | undefined): void {
  ownerNotifier = notifier;
}

export function getOwnerNotifier(): OwnerNotifier | undefined {
  return ownerNotifier;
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
