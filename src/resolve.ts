import { NextFunction, Request, Response } from 'express';
import { pathExists, readJson } from 'fs-extra';
import { createProxyMiddleware } from 'http-proxy-middleware';
import { join } from 'path';

/*
 * Resolvers are Express middleware that resolve a request to a response.
 */

export function fileResolver(routesDirectory: string) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const { method, path } = req;
    console.log(`Resolving ${method.toUpperCase()} ${path}`);

    const filepath = join(routesDirectory, `${path}.${method.toLowerCase()}.json`);
    const exists = await pathExists(filepath);

    if (exists) {
      console.log(`Resolved to file ${filepath}`);
      res.send(await readJson(filepath));
    } else {
      next();
    }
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
