/**
 * Thrown from a route's `upgrade` hook to reject the handshake before any socket
 * opens. Calling `error()` throws (you do not have to write `throw` yourself,
 * though `throw error()` also works).
 */
export class UpgradeError extends Error {
  readonly status: number;

  constructor(status: number, message?: string) {
    super(message ?? `Upgrade rejected with status ${status}`);
    this.name = 'UpgradeError';
    this.status = status;
  }
}

export function error(status: number, message?: string): never {
  throw new UpgradeError(status, message);
}

/**
 * Returns the HTTP status to reject with if `value` looks like an HTTP error —
 * our own `UpgradeError` or anything with a numeric `status` in the 4xx/5xx
 * range (e.g. a thrown `Response` or framework error with a numeric `status`).
 * Otherwise null (treat as a 500).
 */
export function getErrorStatus(value: unknown): number | null {
  if (value instanceof UpgradeError) {
    return inHttpErrorRange(value.status) ? value.status : 500;
  }
  if (value && typeof value === 'object' && 'status' in value) {
    const status = (value as { status: unknown }).status;
    if (typeof status === 'number' && inHttpErrorRange(status)) return status;
  }
  return null;
}

function inHttpErrorRange(status: number): boolean {
  return Number.isInteger(status) && status >= 400 && status <= 599;
}
