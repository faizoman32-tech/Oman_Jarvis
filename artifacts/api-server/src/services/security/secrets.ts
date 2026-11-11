/**
 * Detects and removes secret values (not ordinary words): token-shaped strings
 * and "password: x" style labelled values. "Secret Holdings LLC" is not a secret;
 * "secret = abc123" is.
 */
const SECRET_TOKENS = [
  /\b(?:sk|rk|pk)[-_][A-Za-z0-9_-]{12,}\b/g,
  /\bey[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  /\b(?:ghp|gho|github_pat)_[A-Za-z0-9_]{20,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
];
const LABELLED_SECRET = /\b(password|passwd|pwd|api[_ -]?key|access[_ -]?token|refresh[_ -]?token|secret|token)(\s*[:=]\s*)\S+/gi;

export function redactSecrets(text: string): string {
  let result = text.replace(LABELLED_SECRET, "$1$2[REDACTED]");
  for (const pattern of SECRET_TOKENS) result = result.replace(pattern, "[REDACTED]");
  return result;
}

export function containsSecretValue(text: string): boolean {
  return redactSecrets(text) !== text;
}
