/**
 * Minimal Cookie-header parser. The WebSocket upgrade happens below React
 * Router's request handler, so there's no `Request`-bound cookie helper here —
 * we parse the raw header ourselves. Kept dependency-free on purpose (handles the
 * common cases: trimming, quoted values, and percent-decoding).
 */
export function parseCookies(header: string | undefined): Map<string, string> {
  const cookies = new Map<string, string>();
  if (!header) return cookies;

  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;

    const name = part.slice(0, eq).trim();
    if (!name) continue;
    if (cookies.has(name)) continue; // first-wins, matching RFC 6265

    let value = part.slice(eq + 1).trim();
    if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) {
      value = value.slice(1, -1);
    }

    try {
      cookies.set(name, decodeURIComponent(value));
    } catch {
      cookies.set(name, value);
    }
  }

  return cookies;
}
