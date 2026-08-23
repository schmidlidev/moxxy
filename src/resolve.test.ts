import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { mkdtemp, mkdirp, writeFile, writeJson, remove } from 'fs-extra';
import { join } from 'path';
import { tmpdir } from 'os';
import {
  buildSortedQuery,
  candidatePaths,
  comparePatternSpecificity,
  fileResolver,
  notFoundResolver,
  queryPatternToRegExp,
  readMeta,
} from './resolve';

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

describe('queryPatternToRegExp', () => {
  it('matches an identical literal pattern', () => {
    expect(queryPatternToRegExp('a=1&b=2').test('a=1&b=2')).toBe(true);
  });

  it('is anchored at both ends', () => {
    expect(queryPatternToRegExp('a=1').test('a=1&b=2')).toBe(false);
    expect(queryPatternToRegExp('b=2').test('a=1&b=2')).toBe(false);
  });

  it('matches any run of characters in place of a wildcard', () => {
    const pattern = queryPatternToRegExp('a=*&b=2');
    expect(pattern.test('a=1&b=2')).toBe(true);
    expect(pattern.test('a=anything-at-all&b=2')).toBe(true);
    expect(pattern.test('a=1&b=3')).toBe(false);
  });

  it('matches an empty run of characters', () => {
    expect(queryPatternToRegExp('a=*').test('a=')).toBe(true);
  });

  it('supports several wildcards', () => {
    expect(queryPatternToRegExp('*&tabIndex=17&*').test('account=x&tabIndex=17&tabs=1')).toBe(true);
  });

  it('treats regex metacharacters as literals', () => {
    expect(queryPatternToRegExp('q=a.b').test('q=axb')).toBe(false);
    expect(queryPatternToRegExp('q=a.b').test('q=a.b')).toBe(true);
    expect(queryPatternToRegExp('q=a+b').test('q=a+b')).toBe(true);
    expect(queryPatternToRegExp('account=me#1234').test('account=me#1234')).toBe(true);
  });
});

describe('comparePatternSpecificity', () => {
  it('orders fewer wildcards first', () => {
    expect(['*&b=*', 'a=1&*'].sort(comparePatternSpecificity)).toEqual(['a=1&*', '*&b=*']);
  });

  it('orders more literal characters first when wildcard counts tie', () => {
    expect(['a=*', 'account=*'].sort(comparePatternSpecificity)).toEqual(['account=*', 'a=*']);
  });

  it('falls back to alphabetical order so resolution is stable', () => {
    expect(['b=*', 'a=*'].sort(comparePatternSpecificity)).toEqual(['a=*', 'b=*']);
  });
});

describe('candidatePaths', () => {
  it('returns the query-specific file then the base file', () => {
    expect(candidatePaths('/routes', 'GET', '/search', { q: 'test' })).toEqual([
      join('/routes', 'search.get.q=test.json'),
      join('/routes', 'search.get.json'),
    ]);
  });

  it('returns only the base file when there is no query', () => {
    expect(candidatePaths('/routes', 'GET', '/search', {})).toEqual([
      join('/routes', 'search.get.json'),
    ]);
  });
});

describe('fileResolver wildcards', () => {
  let routesDir: string;

  beforeEach(async () => {
    routesDir = await mkdtemp(join(tmpdir(), 'moxxy-wild-'));
  });

  afterEach(async () => {
    await remove(routesDir);
  });

  function createApp() {
    const app = express();
    app.use(fileResolver(routesDir));
    app.use((_req, res) => {
      res.status(404).json({ fallback: true });
    });
    return app;
  }

  it('resolves a wildcard file when no exact file exists', async () => {
    await writeJson(join(routesDir, 'stash.get.account=*&tabIndex=17.json'), { tab: 17 });

    const res = await request(createApp())
      .get('/stash')
      .query({ account: 'me#1234', tabIndex: '17' });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ tab: 17 });
  });

  it('prefers the exact query file over a wildcard file', async () => {
    await writeJson(join(routesDir, 'search.get.*.json'), { via: 'wildcard' });
    await writeJson(join(routesDir, 'search.get.q=test.json'), { via: 'exact' });

    const res = await request(createApp()).get('/search').query({ q: 'test' });

    expect(res.body).toEqual({ via: 'exact' });
  });

  it('prefers a wildcard file over the base file', async () => {
    await writeJson(join(routesDir, 'search.get.json'), { via: 'base' });
    await writeJson(join(routesDir, 'search.get.q=*.json'), { via: 'wildcard' });

    const res = await request(createApp()).get('/search').query({ q: 'test' });

    expect(res.body).toEqual({ via: 'wildcard' });
  });

  it('picks the most specific wildcard when several match', async () => {
    await writeJson(join(routesDir, 'search.get.*.json'), { via: 'loose' });
    await writeJson(join(routesDir, 'search.get.a=*&q=test.json'), { via: 'specific' });

    const res = await request(createApp()).get('/search').query({ a: '1', q: 'test' });

    expect(res.body).toEqual({ via: 'specific' });
  });

  it('falls through when no wildcard file matches', async () => {
    await writeJson(join(routesDir, 'search.get.q=other&*.json'), { via: 'wildcard' });

    const res = await request(createApp()).get('/search').query({ q: 'test' });

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ fallback: true });
  });

  it('ignores wildcard files for requests without query parameters', async () => {
    await writeJson(join(routesDir, 'search.get.*.json'), { via: 'wildcard' });

    const res = await request(createApp()).get('/search');

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ fallback: true });
  });

  it('does not match a wildcard file belonging to another method', async () => {
    await writeJson(join(routesDir, 'search.post.*.json'), { via: 'post' });

    const res = await request(createApp()).get('/search').query({ q: 'test' });

    expect(res.status).toBe(404);
  });

  it('resolves wildcard files on nested paths', async () => {
    await mkdirp(join(routesDir, 'api', 'v1'));
    await writeJson(join(routesDir, 'api', 'v1', 'users.get.role=*.json'), { nested: true });

    const res = await request(createApp()).get('/api/v1/users').query({ role: 'admin' });

    expect(res.body).toEqual({ nested: true });
  });
});

describe('readMeta', () => {
  let routesDir: string;

  beforeEach(async () => {
    routesDir = await mkdtemp(join(tmpdir(), 'moxxy-meta-'));
  });

  afterEach(async () => {
    await remove(routesDir);
  });

  it('returns null when the mock has no sidecar', async () => {
    const mockPath = join(routesDir, 'thing.get.json');
    await writeJson(mockPath, {});

    expect(await readMeta(mockPath)).toBeNull();
  });

  it('reads status and headers', async () => {
    const mockPath = join(routesDir, 'thing.get.json');
    await writeJson(mockPath, {});
    await writeJson(join(routesDir, 'thing.get.meta.json'), {
      status: 429,
      headers: { 'Retry-After': '60' },
    });

    expect(await readMeta(mockPath)).toEqual({ status: 429, headers: { 'Retry-After': '60' } });
  });

  it('ignores an out-of-range status', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const mockPath = join(routesDir, 'thing.get.json');
    await writeJson(mockPath, {});
    await writeJson(join(routesDir, 'thing.get.meta.json'), { status: 99 });

    expect(await readMeta(mockPath)).toEqual({});
    expect(warn).toHaveBeenCalled();
  });

  it('ignores headers that are not a map of strings', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const mockPath = join(routesDir, 'thing.get.json');
    await writeJson(mockPath, {});
    await writeJson(join(routesDir, 'thing.get.meta.json'), { headers: { 'X-Count': 3 } });

    expect(await readMeta(mockPath)).toEqual({});
    expect(warn).toHaveBeenCalled();
  });

  it('ignores an unparseable sidecar', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const mockPath = join(routesDir, 'thing.get.json');
    await writeJson(mockPath, {});
    await writeFile(join(routesDir, 'thing.get.meta.json'), 'not json');

    expect(await readMeta(mockPath)).toBeNull();
    expect(warn).toHaveBeenCalled();
  });
});

describe('fileResolver meta sidecars', () => {
  let routesDir: string;

  beforeEach(async () => {
    routesDir = await mkdtemp(join(tmpdir(), 'moxxy-sidecar-'));
  });

  afterEach(async () => {
    await remove(routesDir);
  });

  function createApp() {
    const app = express();
    app.use(fileResolver(routesDir));
    app.use((_req, res) => {
      res.status(404).json({ fallback: true });
    });
    return app;
  }

  it('applies the status from the sidecar', async () => {
    await writeJson(join(routesDir, 'thing.get.json'), { error: 'gone' });
    await writeJson(join(routesDir, 'thing.get.meta.json'), { status: 404 });

    const res = await request(createApp()).get('/thing');

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'gone' });
  });

  it('applies headers from the sidecar', async () => {
    await writeJson(join(routesDir, 'thing.get.json'), { ok: true });
    await writeJson(join(routesDir, 'thing.get.meta.json'), {
      headers: { 'X-Rate-Limit-Account': '5:10:60' },
    });

    const res = await request(createApp()).get('/thing');

    expect(res.status).toBe(200);
    expect(res.headers['x-rate-limit-account']).toBe('5:10:60');
  });

  it('applies status and headers together', async () => {
    await writeJson(join(routesDir, 'thing.get.json'), { error: 'slow down' });
    await writeJson(join(routesDir, 'thing.get.meta.json'), {
      status: 429,
      headers: { 'Retry-After': '60' },
    });

    const res = await request(createApp()).get('/thing');

    expect(res.status).toBe(429);
    expect(res.headers['retry-after']).toBe('60');
  });

  it('serves a 200 when there is no sidecar', async () => {
    await writeJson(join(routesDir, 'thing.get.json'), { ok: true });

    const res = await request(createApp()).get('/thing');

    expect(res.status).toBe(200);
  });

  it('applies the sidecar of a query-specific file', async () => {
    await writeJson(join(routesDir, 'thing.get.json'), { via: 'base' });
    await writeJson(join(routesDir, 'thing.get.q=bad.json'), { error: 'nope' });
    await writeJson(join(routesDir, 'thing.get.q=bad.meta.json'), { status: 400 });

    const res = await request(createApp()).get('/thing').query({ q: 'bad' });

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'nope' });
  });

  it('applies the sidecar of a wildcard file without serving the sidecar itself', async () => {
    await writeJson(join(routesDir, 'thing.get.q=*.json'), { via: 'wildcard' });
    await writeJson(join(routesDir, 'thing.get.q=*.meta.json'), { status: 503 });

    const res = await request(createApp()).get('/thing').query({ q: 'anything' });

    expect(res.status).toBe(503);
    expect(res.body).toEqual({ via: 'wildcard' });
  });
});

describe('notFoundResolver', () => {
  const routesDir = '/routes';

  function createApp() {
    const app = express();
    app.use(fileResolver(routesDir));
    app.use(notFoundResolver(routesDir));
    return app;
  }

  it('reports the files it looked for', async () => {
    const res = await request(createApp()).get('/search').query({ q: 'test' });

    expect(res.status).toBe(501);
    expect(res.body).toEqual({
      error: 'No mock file matched this request and proxying is disabled.',
      method: 'GET',
      path: '/search',
      tried: ['search.get.q=test.json', 'search.get.json'],
    });
  });

  it('reports only the base file when there is no query', async () => {
    const res = await request(createApp()).post('/items');

    expect(res.status).toBe(501);
    expect(res.body.method).toBe('POST');
    expect(res.body.tried).toEqual(['items.post.json']);
  });
});
