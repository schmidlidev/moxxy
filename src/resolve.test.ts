import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import express from 'express';
import request from 'supertest';
import { mkdtemp, mkdirp, writeJson, remove } from 'fs-extra';
import { join } from 'path';
import { tmpdir } from 'os';
import { buildSortedQuery, fileResolver } from './resolve';

describe('buildSortedQuery', () => {
  it('returns an empty string for an empty query object', () => {
    expect(buildSortedQuery({})).toBe('');
  });

  it('returns a single key-value pair', () => {
    expect(buildSortedQuery({ name: 'alice' })).toBe('name=alice');
  });

  it('sorts keys alphabetically', () => {
    expect(buildSortedQuery({ z: '3', a: '1', m: '2' })).toBe('a=1&m=2&z=3');
  });

  it('produces the same output regardless of insertion order', () => {
    const forward = buildSortedQuery({ a: '1', b: '2' });
    const reverse = buildSortedQuery({ b: '2', a: '1' });
    expect(forward).toBe(reverse);
    expect(forward).toBe('a=1&b=2');
  });

  it('filters out array values', () => {
    expect(buildSortedQuery({ tags: ['x', 'y'], name: 'bob' })).toBe('name=bob');
  });

  it('filters out nested object values', () => {
    expect(buildSortedQuery({ filter: { nested: 'val' } as never, id: '42' })).toBe('id=42');
  });

  it('returns an empty string when all values are non-string', () => {
    expect(buildSortedQuery({ a: ['1', '2'], b: undefined })).toBe('');
  });
});

describe('fileResolver', () => {
  let routesDir: string;

  beforeEach(async () => {
    routesDir = await mkdtemp(join(tmpdir(), 'moxxy-test-'));
  });

  afterEach(async () => {
    await remove(routesDir);
  });

  function createApp() {
    const app = express();
    app.use(fileResolver(routesDir));
    // Fallback so we can assert that `next()` was called.
    app.use((_req, res) => {
      res.status(404).json({ fallback: true });
    });
    return app;
  }

  it('resolves a GET request to the matching mock file', async () => {
    const mockData = { greeting: 'hello' };
    const filePath = join(routesDir, 'hello.get.json');
    await writeJson(filePath, mockData);

    const app = createApp();
    const res = await request(app).get('/hello');

    expect(res.status).toBe(200);
    expect(res.body).toEqual(mockData);
  });

  it('resolves a POST request to the matching mock file', async () => {
    const mockData = { created: true };
    const filePath = join(routesDir, 'items.post.json');
    await writeJson(filePath, mockData);

    const app = createApp();
    const res = await request(app).post('/items');

    expect(res.status).toBe(200);
    expect(res.body).toEqual(mockData);
  });

  it('calls next() when no mock file exists', async () => {
    const app = createApp();
    const res = await request(app).get('/missing');

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ fallback: true });
  });

  it('resolves nested paths', async () => {
    const mockData = { nested: 'response' };
    await mkdirp(join(routesDir, 'api', 'v1'));
    await writeJson(join(routesDir, 'api', 'v1', 'users.get.json'), mockData);

    const app = createApp();
    const res = await request(app).get('/api/v1/users');

    expect(res.status).toBe(200);
    expect(res.body).toEqual(mockData);
  });

  it('resolves a query-specific mock file when query params are present', async () => {
    const queryMock = { result: 'filtered' };
    const filePath = join(routesDir, 'search.get.q=test.json');
    await writeJson(filePath, queryMock);

    const app = createApp();
    const res = await request(app).get('/search').query({ q: 'test' });

    expect(res.status).toBe(200);
    expect(res.body).toEqual(queryMock);
  });

  it('falls back to the base mock when the query-specific file does not exist', async () => {
    const baseMock = { result: 'base' };
    await writeJson(join(routesDir, 'search.get.json'), baseMock);

    const app = createApp();
    const res = await request(app).get('/search').query({ q: 'anything' });

    expect(res.status).toBe(200);
    expect(res.body).toEqual(baseMock);
  });

  it('prefers the query-specific file over the base file', async () => {
    const baseMock = { result: 'base' };
    const queryMock = { result: 'specific' };
    await writeJson(join(routesDir, 'search.get.json'), baseMock);
    await writeJson(join(routesDir, 'search.get.q=test.json'), queryMock);

    const app = createApp();
    const res = await request(app).get('/search').query({ q: 'test' });

    expect(res.status).toBe(200);
    expect(res.body).toEqual(queryMock);
  });

  it('sorts query parameters when resolving to a file', async () => {
    const mockData = { sorted: true };
    // File uses alphabetically sorted params: a=1&b=2
    await writeJson(join(routesDir, 'search.get.a=1&b=2.json'), mockData);

    const app = createApp();
    // Send params in reverse order — should still match
    const res = await request(app).get('/search').query({ b: '2', a: '1' });

    expect(res.status).toBe(200);
    expect(res.body).toEqual(mockData);
  });

  it('does not match a different HTTP method', async () => {
    await writeJson(join(routesDir, 'items.get.json'), { method: 'get' });

    const app = createApp();
    const res = await request(app).post('/items');

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ fallback: true });
  });
});
