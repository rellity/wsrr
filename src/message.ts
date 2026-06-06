import type { RawData } from 'ws';

/**
 * A received WebSocket message. Lazily decodes — `text()`/`json()` only run when
 * called, and `text()` is cached. `T` is the expected parsed shape (the server's
 * incoming protocol), so `json()` is typed without an annotation.
 */
export interface Message<T = unknown> {
  /** Decode the payload as a UTF-8 string. */
  text(): string;
  /** Parse the payload as JSON (typed as `T`, override with `json<U>()`). */
  json<U = T>(): U;
  /** The raw bytes. */
  readonly raw: Buffer;
  /** Whether the frame was sent as binary. */
  readonly isBinary: boolean;
}

export function createMessage(data: RawData, isBinary: boolean): Message {
  const buffer = toBuffer(data);
  let cachedText: string | undefined;

  return {
    isBinary,
    get raw() {
      return buffer;
    },
    text() {
      return (cachedText ??= buffer.toString('utf8'));
    },
    json() {
      return JSON.parse(this.text());
    },
  };
}

function toBuffer(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  if (data instanceof ArrayBuffer) return Buffer.from(data);
  return Buffer.from(data as ArrayBufferView as Uint8Array);
}
