import { safeStorage } from 'electron';
import type { Repos } from '../db/repos/index';
import type { SecretStore } from '../chat/orchestrator';

/**
 * API keys encrypted with Electron safeStorage (macOS Keychain-backed key). Ciphertext
 * lives in SQLite; plaintext only in memory, cached to avoid repeated Keychain access.
 */
export class KeychainSecrets implements SecretStore {
  private readonly cache = new Map<string, string>();
  /** Ciphertexts this app identity can't decrypt; remembered so we don't retry every render. */
  private readonly undecryptable = new Set<string>();

  constructor(private readonly repos: Repos) {}

  get(accountId: string): string | null {
    const hit = this.cache.get(accountId);
    if (hit) return hit;
    const ciphertext = this.repos.secrets.get(accountId);
    if (!ciphertext || this.undecryptable.has(accountId)) return null;
    try {
      const plain = safeStorage.decryptString(ciphertext);
      this.cache.set(accountId, plain);
      return plain;
    } catch {
      // Encrypted by a different app identity (e.g. dev build vs packaged app, or another
      // Mac user). Treat as missing so the account shows "needs credentials".
      this.undecryptable.add(accountId);
      return null;
    }
  }

  has(accountId: string): boolean {
    return this.cache.has(accountId) || (this.repos.secrets.has(accountId) && this.get(accountId) !== null);
  }

  set(accountId: string, plaintext: string): void {
    if (!safeStorage.isEncryptionAvailable()) throw new Error('OS encryption (Keychain) is unavailable; refusing to store the key');
    this.repos.secrets.set(accountId, safeStorage.encryptString(plaintext.trim()));
    this.cache.set(accountId, plaintext.trim());
    this.undecryptable.delete(accountId);
  }

  forget(accountId: string): void {
    this.cache.delete(accountId);
    this.undecryptable.delete(accountId);
  }

  /** After Settings › General › Forget all credentials. */
  forgetAll(): void {
    this.cache.clear();
    this.undecryptable.clear();
  }
}

/** Encrypted values by string key (MCP tokens, client secrets, secret env values). */
export interface KeyedSecrets {
  get(key: string): string | null;
  set(key: string, value: string): void;
  delete(key: string): void;
}

/** KeyedSecrets on the mcp_secrets table, encrypted with safeStorage like API keys. */
export class KeychainKeyedSecrets implements KeyedSecrets {
  constructor(private readonly repos: Pick<Repos, 'mcpSecrets'>) {}

  get(key: string): string | null {
    const c = this.repos.mcpSecrets.get(key);
    if (!c) return null;
    try {
      return safeStorage.decryptString(c);
    } catch {
      return null;
    }
  }

  set(key: string, value: string): void {
    if (!safeStorage.isEncryptionAvailable()) throw new Error('OS encryption (Keychain) is unavailable; refusing to store the secret');
    this.repos.mcpSecrets.set(key, safeStorage.encryptString(value));
  }

  delete(key: string): void {
    this.repos.mcpSecrets.delete(key);
  }
}
