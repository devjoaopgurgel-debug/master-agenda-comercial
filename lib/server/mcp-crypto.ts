import { Buffer } from 'node:buffer';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { z } from 'zod';

const encoded = z.string().regex(/^[\w-]+$/);
const envelope = z
  .object({
    keyId: encoded.max(64),
    iv: encoded.length(16),
    tag: encoded.length(22),
    data: encoded.max(65536),
  })
  .strict();
export type Sealed = z.infer<typeof envelope>;

export class McpVault {
  readonly #keys: Map<string, Buffer>;

  constructor(
    private readonly activeKey: string,
    keys: ReadonlyMap<string, Uint8Array>,
  ) {
    this.#keys = new Map([...keys].map(([id, key]) => [id, Buffer.from(key)]));
    if (
      !envelope.shape.keyId.safeParse(activeKey).success ||
      !this.#keys.has(activeKey) ||
      [...this.#keys.values()].some((key) => key.length !== 32)
    )
      throw new Error('Configuração do cofre inválida.');
  }

  seal(value: unknown, context: string): Sealed {
    const iv = randomBytes(12);
    const cipher = createCipheriv(
      'aes-256-gcm',
      this.#keys.get(this.activeKey)!,
      iv,
    );
    cipher.setAAD(Buffer.from(context + ':' + this.activeKey));
    const data = Buffer.concat([
      cipher.update(JSON.stringify(value), 'utf8'),
      cipher.final(),
    ]);
    if (data.length > 49152) throw new Error('Limite do cofre excedido.');
    return {
      keyId: this.activeKey,
      iv: iv.toString('base64url'),
      tag: cipher.getAuthTag().toString('base64url'),
      data: data.toString('base64url'),
    };
  }

  open<T>(value: unknown, context: string, schema: z.ZodType<T>): T {
    try {
      const sealed = envelope.parse(value);
      const key = this.#keys.get(sealed.keyId);
      if (!key) throw new Error();
      const decipher = createDecipheriv(
        'aes-256-gcm',
        key,
        Buffer.from(sealed.iv, 'base64url'),
      );
      decipher.setAAD(Buffer.from(context + ':' + sealed.keyId));
      decipher.setAuthTag(Buffer.from(sealed.tag, 'base64url'));
      const plain = Buffer.concat([
        decipher.update(Buffer.from(sealed.data, 'base64url')),
        decipher.final(),
      ]);
      return schema.parse(JSON.parse(plain.toString('utf8')));
    } catch {
      throw new Error('Credencial protegida indisponível.');
    }
  }
}
