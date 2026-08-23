import { NextFunction, Request, Response } from 'express';
import { pathExists, readdir, readJson } from 'fs-extra';
import { createProxyMiddleware } from 'http-proxy-middleware';
import { basename, dirname, join, relative } from 'path';

/*
 * Resolvers are Express middleware that resolve a request to a response.
 */

const JSON_SUFFIX = '.json';
const META_SUFFIX = '.meta.json';
const WILDCARD = '*';

/** Response metadata read from a mock's `.meta.json` sidecar. */
export type MockMeta = {
  status?: number;
  headers?: Record<string, string>;
};

/**
 * Build a sorted, deterministic query string from Express's parsed query object.
 * Sorting ensures that `?a=1&b=2` and `?b=2&a=1` resolve to the same file.
 */
export function buildSortedQuery(query: Request['query']): string {
  const keys = Object.keys(query).sort();
  if (keys.length === 0) return '';

  return keys
    .map((key) => {
      const value = query[key];
      // Only support simple string values — ignore arrays and nested objects
      // so filenames stay predictable.
      if (typeof value === 'string') {
        return `${key}=${value}`;
      }
      return null;
    })
    .filter((entry): entry is string => entry !== null)
    .join('&');
}

/**
 * The literal (non-wildcard) files a request could resolve to, most specific
 * first: the query-specific file, then the base file. Shared with
 * `notFoundResolver` so it can report the filenames it looked for.
 */
export function candidatePaths(
  routesDirectory: string,
  method: string,
  path: string,
  query: Request['query'],
): string[] {
  const methodSuffix = method.toLowerCase();
  const sortedQuery = buildSortedQuery(query);
  const basePath = join(routesDirectory, `${path}.${methodSuffix}${JSON_SUFFIX}`);

  if (!sortedQuery) return [basePath];

  return [join(routesDirectory, `${path}.${methodSuffix}.${sortedQuery}${JSON_SUFFIX}`), basePath];
}

/**
 * Translate a query-string pattern into an anchored RegExp where `*` matches
 * any run of characters and every other character is literal — query strings
 * are full of regex metacharacters (`$`, `.`, `+`, `?`) that must not be
 * treated as such.
 */
export function queryPatternToRegExp(pattern: string): RegExp {
  const escaped = pattern
    .split(WILDCARD)
    .map((literal) => literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('.*');

  return new RegExp(`^${escaped}$`);
}

/**
 * Order wildcard patterns most-specific-first: fewer wildcards wins, then more
 * literal characters, then alphabetically — the last tiebreak keeps resolution
 * stable across machines, since directory read order isn't guaranteed.
 */
export function comparePatternSpecificity(a: string, b: string): number {
  const wildcardsA = a.split(WILDCARD).length - 1;
  const wildcardsB = b.split(WILDCARD).length - 1;
  if (wildcardsA !== wildcardsB) return wildcardsA - wildcardsB;

  const literalsA = a.length - wildcardsA;
  const literalsB = b.length - wildcardsB;
  if (literalsA !== literalsB) return literalsB - literalsA;

  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Wildcard files whose query pattern matches this request, most specific first.
 */
async function wildcardPaths(
  routesDirectory: string,
  method: string,
  path: string,
  sortedQuery: string,
): Promise<string[]> {
  const directory = join(routesDirectory, dirname(path));
  const prefix = `${basename(path)}.${method.toLowerCase()}.`;

  let entries: string[];
  try {
    entries = await readdir(directory);
  } catch {
    return [];
  }

  return entries
    .filter(
      (entry) =>
        entry.startsWith(prefix) && entry.endsWith(JSON_SUFFIX) && !entry.endsWith(META_SUFFIX),
    )
    .map((entry) => entry.slice(prefix.length, -JSON_SUFFIX.length))
    .filter(
      (pattern) => pattern.includes(WILDCARD) && queryPatternToRegExp(pattern).test(sortedQuery),
    )
    .sort(comparePatternSpecificity)
    .map((pattern) => join(directory, `${prefix}${pattern}${JSON_SUFFIX}`));
}

/**
 * Read a mock's `.meta.json` sidecar, if it has one. A malformed sidecar is
 * reported and skipped rather than failing the request — the body is still the
 * useful part, and a typo in the metadata shouldn't take the mock down.
 */
export async function readMeta(mockPath: string): Promise<MockMeta | null> {
  const metaPath = `${mockPath.slice(0, -JSON_SUFFIX.length)}${META_SUFFIX}`;
  if (!(await pathExists(metaPath))) return null;

  let raw: unknown;
  try {
    raw = await readJson(metaPath);
  } catch (error) {
    console.warn(`Ignoring unreadable meta file ${metaPath}: ${(error as Error).message}`);
    return null;
  }

  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    console.warn(`Ignoring meta file ${metaPath}: expected a JSON object.`);
    return null;
  }

  const { status, headers } = raw as { status?: unknown; headers?: unknown };
  const meta: MockMeta = {};

  if (status !== undefined) {
    if (typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599) {
      meta.status = status;
    } else {
      console.warn(`Ignoring "status" in ${metaPath}: expected an integer between 100 and 599.`);
    }
  }

  if (headers !== undefined) {
    const isHeaderMap =
      typeof headers === 'object' &&
      headers !== null &&
      !Array.isArray(headers) &&
      Object.values(headers).every((value) => typeof value === 'string');

    if (isHeaderMap) {
      meta.headers = headers as Record<string, string>;
    } else {
      console.warn(`Ignoring "headers" in ${metaPath}: expected an object of string values.`);
    }
  }

  return meta;
}

/**
 * Serve a mock file if it exists, applying its `.meta.json` sidecar. Returns
 * false when the file isn't there, so callers can try the next candidate.
 */
async function sendMock(res: Response, filepath: string): Promise<boolean> {
  if (!(await pathExists(filepath))) return false;

  console.log(`Resolved to file ${filepath}`);
  const body = await readJson(filepath);
  const meta = await readMeta(filepath);

  if (meta?.headers) res.set(meta.headers);
  if (meta?.status) res.status(meta.status);

  res.send(body);
  return true;
}

export function fileResolver(routesDirectory: string) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const { method, path, query } = req;
    console.log(`Resolving ${method.toUpperCase()} ${path}`);

    const sortedQuery = buildSortedQuery(query);
    const [exactMatch, baseFallback] = candidatePaths(routesDirectory, method, path, query);

    if (await sendMock(res, exactMatch)) return;

    // Only a request with query parameters can match a wildcard or fall back
    // to the base file - without a query the base file was the exact match
    // already tried above. Scanning the directory is deferred until here so
    // exact matches never pay for it.
    if (sortedQuery) {
      for (const wildcardPath of await wildcardPaths(routesDirectory, method, path, sortedQuery)) {
        if (await sendMock(res, wildcardPath)) return;
      }

      if (await sendMock(res, baseFallback)) return;
    }

    next();
  };
}

/**
 * Terminal resolver for services configured with `proxy: false`. Nothing
 * matched and there is nowhere to forward the request to, so answer with the
 * filenames that would have matched instead of Express's default HTML 404.
 */
export function notFoundResolver(routesDirectory: string) {
  return (req: Request, res: Response) => {
    const { method, path, query } = req;
    const tried = candidatePaths(routesDirectory, method, path, query).map((candidate) =>
      relative(routesDirectory, candidate),
    );

    console.log(`No mock matched ${method.toUpperCase()} ${path} and proxying is disabled.`);

    res.status(501).json({
      error: 'No mock file matched this request and proxying is disabled.',
      method: method.toUpperCase(),
      path,
      tried,
    });
  };
}

export function proxyResolver(host: string) {
  // NOTE: `req.url` reflects the request path as seen by this middleware.
  // fileResolver and proxyResolver must both be mounted at the app root
  // (no path argument to `app.use`) so it stays the full, unrewritten
  // request path rather than a path relative to some mount point.
  return createProxyMiddleware({
    target: host,
    changeOrigin: true,
    on: {
      proxyReq: (_proxyReq, req) => {
        console.log(`Resolving to ${host}${req.url}`);
      },
    },
  });
}
