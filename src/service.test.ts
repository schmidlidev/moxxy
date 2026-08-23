import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtemp, mkdirp, writeJson, remove } from 'fs-extra';
import { join } from 'path';
import { tmpdir } from 'os';
import request from 'supertest';
import express from 'express';
import { fileResolver, notFoundResolver } from './resolve';

/**
 * Service-level tests that exercise the config loading and the full
 * Express middleware stack (fileResolver → fallback) against a temporary
 * directory tree that mirrors the expected moxxy layout.
 *
 * We recreate the app setup from service.ts here instead of importing
 * `initializeApp` directly, because `initializeApp` calls `app.listen`
 * which binds a real port. By assembling the same middleware stack in
 * tests we exercise the same code paths without port conflicts.
 */

async function loadServiceConfig(servicePath: string) {
  const { readJSON } = await import('fs-extra');
  return await readJSON(join(servicePath, 'config.json'));
}

describe('loadServiceConfig', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await mkdtemp(join(tmpdir(), 'moxxy-svc-'));
  });

  afterEach(async () => {
    await remove(tmpDir);
  });

  it('reads and returns the service config.json', async () => {
    const config = { port: '3000', proxy: { host: 'https://api.example.com' } };
    await writeJson(join(tmpDir, 'config.json'), config);

    const result = await loadServiceConfig(tmpDir);

    expect(result).toEqual(config);
  });

  it('reads a config without a proxy field', async () => {
    const config = { port: '4000' };
    await writeJson(join(tmpDir, 'config.json'), config);

    const result = await loadServiceConfig(tmpDir);

    expect(result).toEqual(config);
  });

  it('throws when config.json does not exist', async () => {
    await expect(loadServiceConfig(tmpDir)).rejects.toThrow();
  });
});

describe('service integration', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await mkdtemp(join(tmpdir(), 'moxxy-integ-'));
  });

  afterEach(async () => {
    await remove(tmpDir);
  });

  /**
   * Build an Express app that mirrors what `initializeApp` does, but
   * without calling `app.listen()`.
   */
  function buildApp(routesDirectory: string) {
    const app = express();
    app.use(fileResolver(routesDirectory));
    app.use((_req, res) => {
      res.status(404).json({ error: 'not found' });
    });
    return app;
  }

  it('serves a mock response for a matching route', async () => {
    const routesDir = join(tmpDir, 'routes');
    await mkdirp(routesDir);
    await writeJson(join(routesDir, 'users.get.json'), [{ id: 1, name: 'Alice' }]);

    const app = buildApp(routesDir);
    const res = await request(app).get('/users');

    expect(res.status).toBe(200);
    expect(res.body).toEqual([{ id: 1, name: 'Alice' }]);
  });

  it('returns 404 for routes without mock files', async () => {
    const routesDir = join(tmpDir, 'routes');
    await mkdirp(routesDir);

    const app = buildApp(routesDir);
    const res = await request(app).get('/nonexistent');

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'not found' });
  });

  it('serves different responses per HTTP method', async () => {
    const routesDir = join(tmpDir, 'routes');
    await mkdirp(routesDir);
    await writeJson(join(routesDir, 'items.get.json'), { action: 'list' });
    await writeJson(join(routesDir, 'items.post.json'), { action: 'create' });

    const app = buildApp(routesDir);

    const getRes = await request(app).get('/items');
    expect(getRes.body).toEqual({ action: 'list' });

    const postRes = await request(app).post('/items');
    expect(postRes.body).toEqual({ action: 'create' });
  });

  it('serves deeply nested routes', async () => {
    const routesDir = join(tmpDir, 'routes');
    await mkdirp(join(routesDir, 'api', 'v2', 'admin'));
    await writeJson(join(routesDir, 'api', 'v2', 'admin', 'settings.get.json'), {
      theme: 'dark',
    });

    const app = buildApp(routesDir);
    const res = await request(app).get('/api/v2/admin/settings');

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ theme: 'dark' });
  });

  it('handles multiple services by building separate apps', async () => {
    // Service A
    const routesDirA = join(tmpDir, 'serviceA', 'routes');
    await mkdirp(routesDirA);
    await writeJson(join(routesDirA, 'ping.get.json'), { service: 'A' });

    // Service B
    const routesDirB = join(tmpDir, 'serviceB', 'routes');
    await mkdirp(routesDirB);
    await writeJson(join(routesDirB, 'ping.get.json'), { service: 'B' });

    const appA = buildApp(routesDirA);
    const appB = buildApp(routesDirB);

    const resA = await request(appA).get('/ping');
    const resB = await request(appB).get('/ping');

    expect(resA.body).toEqual({ service: 'A' });
    expect(resB.body).toEqual({ service: 'B' });
  });
});

describe('mock-only services', () => {
  let tmpDir: string;

  beforeEach(async () => {
    tmpDir = await mkdtemp(join(tmpdir(), 'moxxy-mockonly-'));
  });

  afterEach(async () => {
    await remove(tmpDir);
  });

  /**
   * Mirrors the `proxy: false` branch of `initializeApp`, without binding a
   * port.
   */
  function buildMockOnlyApp(routesDirectory: string) {
    const app = express();
    app.use(fileResolver(routesDirectory));
    app.use(notFoundResolver(routesDirectory));
    return app;
  }

  it('loads a config that disables proxying', async () => {
    await writeJson(join(tmpDir, 'config.json'), { port: '3000', proxy: false });

    const config = await loadServiceConfig(tmpDir);

    expect(config).toEqual({ port: '3000', proxy: false });
  });

  it('still serves matching mocks', async () => {
    const routesDir = join(tmpDir, 'routes');
    await mkdirp(routesDir);
    await writeJson(join(routesDir, 'users.get.json'), [{ id: 1 }]);

    const res = await request(buildMockOnlyApp(routesDir)).get('/users');

    expect(res.status).toBe(200);
    expect(res.body).toEqual([{ id: 1 }]);
  });

  it('answers unmatched requests with JSON rather than Express HTML', async () => {
    const routesDir = join(tmpDir, 'routes');
    await mkdirp(routesDir);

    const res = await request(buildMockOnlyApp(routesDir)).get('/users').query({ page: '2' });

    expect(res.status).toBe(501);
    expect(res.type).toBe('application/json');
    expect(res.body.tried).toEqual(['users.get.page=2.json', 'users.get.json']);
  });
});
