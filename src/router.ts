/**
 * Tiny path-pattern router. Patterns look like familiar file-router routes:
 *   '/ws/notifications'   -> static
 *   '/ws/room/:id'        -> ':id' captured into params
 * No dependency; ~1 regex per route.
 */

export interface CompiledRoute<T> {
  pattern: string;
  regex: RegExp;
  paramNames: string[];
  /** Higher = matched first. More static segments win; params lose. */
  specificity: number;
  payload: T;
}

export interface RouteMatch<T> {
  payload: T;
  params: Record<string, string>;
}

export function compileRoute<T>(pattern: string, payload: T): CompiledRoute<T> {
  const normalized = pattern.length > 1 && pattern.endsWith('/') ? pattern.slice(0, -1) : pattern;
  const segments = normalized.split('/').filter(Boolean);
  const paramNames: string[] = [];
  let staticSegments = 0;

  const parts = segments.map((segment) => {
    if (segment.startsWith(':')) {
      paramNames.push(segment.slice(1));
      return '/([^/]+)';
    }
    staticSegments += 1;
    return '/' + escapeRegExp(segment);
  });

  const source = '^' + (parts.join('') || '/') + '/?$';

  return {
    pattern: normalized,
    regex: new RegExp(source),
    paramNames,
    specificity: staticSegments * 100 - paramNames.length,
    payload,
  };
}

/** Routes are expected to be pre-sorted by descending specificity. */
export function matchRoutes<T>(
  routes: readonly CompiledRoute<T>[],
  pathname: string,
): RouteMatch<T> | null {
  for (const route of routes) {
    const matched = route.regex.exec(pathname);
    if (!matched) continue;

    const params: Record<string, string> = {};
    route.paramNames.forEach((name, index) => {
      const value = matched[index + 1];
      if (value === undefined) return;
      try {
        params[name] = decodeURIComponent(value);
      } catch {
        params[name] = value;
      }
    });

    return { payload: route.payload, params };
  }
  return null;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
