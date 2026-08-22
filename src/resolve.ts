import { NextFunction, Request, Response } from 'express';
import { pathExists, readJson } from 'fs-extra';
import { createProxyMiddleware } from 'http-proxy-middleware';
import { join } from 'path';

/*
 * Resolvers are Express middleware that resolve a request to a response.
 */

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

export function fileResolver(routesDirectory: string) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const { method, path, query } = req;
    console.log(`Resolving ${method.toUpperCase()} ${path}`);

    const methodSuffix = method.toLowerCase();
    const sortedQuery = buildSortedQuery(query);

    // When the request has query parameters, try a query-specific mock file
    // first, then fall back to the base file (no query). Requests without
    // query parameters only try the base file, preserving existing behavior.
    const candidates = sortedQuery
      ? [
          join(routesDirectory, `${path}.${methodSuffix}.${sortedQuery}.json`),
          join(routesDirectory, `${path}.${methodSuffix}.json`),
        ]
      : [join(routesDirectory, `${path}.${methodSuffix}.json`)];

    for (const filepath of candidates) {
      if (await pathExists(filepath)) {
        console.log(`Resolved to file ${filepath}`);
        res.send(await readJson(filepath));
        return;
      }
    }

    next();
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
