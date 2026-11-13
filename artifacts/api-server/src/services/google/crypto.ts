import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/** Problems with JARVIS_TOKEN_KEY. Messages never contain the key. */
export class TokenKeyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TokenKeyError";
  }
}

export function tokenKeyProblem(env: NodeJS.ProcessEnv = process.env): string | null {
  const raw = env.JARVIS_TOKEN_KEY?.trim();
  if (!raw) return "JARVIS_TOKEN_KEY is not set.";
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(raw) || Buffer.from(raw, "base64").length !== 32) {
    return "JARVIS_TOKEN_KEY must be 32 random bytes in base64 (see replit.md).";
  }
  return null;
}

function key(env: NodeJS.ProcessEnv): Buffer {
  const problem = tokenKeyProblem(env);
  if (problem) throw new TokenKeyError(problem);
  return Buffer.from(env.JARVIS_TOKEN_KEY!.trim(), "base64");
}

/** AES-256-GCM: "v1.<iv>.<tag>.<ciphertext>", each part base64url. */
export function encryptSecret(plain: string, env: NodeJS.ProcessEnv = process.env): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(env), iv);
  const ciphertext = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64url"), cipher.getAuthTag().toString("base64url"), ciphertext.toString("base64url")].join(".");
}

export function decryptSecret(sealed: string, env: NodeJS.ProcessEnv = process.env): string {
  const [version, iv, tag, ciphertext] = sealed.split(".");
  if (version !== "v1" || !iv || !tag || ciphertext === undefined) throw new TokenKeyError("Stored token has an unknown format.");
  try {
    const decipher = createDecipheriv("aes-256-gcm", key(env), Buffer.from(iv, "base64url"));
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(ciphertext, "base64url")), decipher.final()]).toString("utf8");
  } catch (error) {
    if (error instanceof TokenKeyError) throw error;
    // Wrong key or tampered data: the token cannot be used.
    throw new TokenKeyError("Stored token could not be decrypted (JARVIS_TOKEN_KEY changed?). Connect Google again.");
  }
}
