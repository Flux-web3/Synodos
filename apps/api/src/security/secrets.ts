import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { inspect } from 'node:util';

/**
 * Sensitive-value handling for FUTURE venue-issued credentials (API keys, OAuth tokens). Nothing in
 * this release creates or stores such a credential; these primitives exist so the first connector is
 * built on them rather than on ad-hoc strings. See docs/venue-account-authorization.md §3.
 */

const REDACTED = '[REDACTED]';

/**
 * A secret that cannot leak by accident: string conversion, JSON serialization (logs, API responses,
 * audit metadata, LLM prompts) and util.inspect all yield "[REDACTED]". Only reveal() returns the value,
 * which makes every legitimate use greppable.
 */
export class RedactedSecret {
  readonly #value: string;
  constructor(value: string) {
    if (!value) throw new TypeError('secret must be non-empty');
    this.#value = value;
  }
  reveal(): string {
    return this.#value;
  }
  toString(): string {
    return REDACTED;
  }
  toJSON(): string {
    return REDACTED;
  }
  [inspect.custom](): string {
    return REDACTED;
  }
}

/** Encrypted-at-rest form. Contains no plaintext; `keyId` enables rotation. */
export interface SealedSecret {
  v: 1;
  keyId: string;
  iv: string;
  tag: string;
  ciphertext: string;
}

/**
 * Envelope-style AES-256-GCM sealing with key ids. Keys come from a managed secret store (KMS) in a
 * future deployment, never from the repository. The associated data binds a ciphertext to its owner
 * and venue connection, so a sealed credential copied onto another user's row fails to open.
 */
export class CredentialVault {
  constructor(
    private readonly keys: ReadonlyMap<string, Buffer>,
    private readonly activeKeyId: string,
  ) {
    for (const [id, k] of keys) if (k.length !== 32) throw new Error(`key ${id} must be 32 bytes`);
    if (!keys.has(activeKeyId)) throw new Error('active key id is not in the key set');
  }

  seal(secret: RedactedSecret, associatedData: string): SealedSecret {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.keys.get(this.activeKeyId)!, iv);
    cipher.setAAD(Buffer.from(associatedData, 'utf8'));
    const ciphertext = Buffer.concat([cipher.update(secret.reveal(), 'utf8'), cipher.final()]);
    return {
      v: 1,
      keyId: this.activeKeyId,
      iv: iv.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'),
      ciphertext: ciphertext.toString('base64'),
    };
  }

  open(sealed: SealedSecret, associatedData: string): RedactedSecret {
    const key = this.keys.get(sealed.keyId);
    if (!key) throw new Error(`unknown key id ${sealed.keyId} (retired key or wrong vault)`);
    const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(sealed.iv, 'base64'));
    decipher.setAAD(Buffer.from(associatedData, 'utf8'));
    decipher.setAuthTag(Buffer.from(sealed.tag, 'base64'));
    const plain = Buffer.concat([
      decipher.update(Buffer.from(sealed.ciphertext, 'base64')),
      decipher.final(), // throws on tampering or wrong associated data
    ]).toString('utf8');
    return new RedactedSecret(plain);
  }

  /** Re-seal under the active key (key rotation). The plaintext never leaves this method. */
  rotate(sealed: SealedSecret, associatedData: string): SealedSecret {
    return this.seal(this.open(sealed, associatedData), associatedData);
  }
}

/** Key names whose values are never logged or persisted in audit metadata. */
export const SENSITIVE_KEY =
  /^(password|newpassword|currentpassword|passphrase|token|accesstoken|refreshtoken|idtoken|apikey|apisecret|secret|clientsecret|privatekey|seedphrase|mnemonic|credential|credentials|authorization|cookie|signature|venuepassword|venueusername)$/i;

/** Deep copy with every sensitive key's value replaced. Used for audit metadata. */
export function redactSensitive(value: unknown, depth = 0): unknown {
  if (depth > 8) return REDACTED;
  if (value instanceof RedactedSecret) return REDACTED;
  if (Array.isArray(value)) return value.map((v) => redactSensitive(v, depth + 1));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = SENSITIVE_KEY.test(k.replace(/[_-]/g, ''))
        ? REDACTED
        : redactSensitive(v, depth + 1);
    }
    return out;
  }
  return value;
}
