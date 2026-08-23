# Moxxy

Moxxy is a mock and a proxy for developing against APIs that may or may not exist.
With Moxxy you can mock responses to specific requests and proxy all other requests to a live service.

## Features

- Mock/Proxy multiple services simultaneously.
- Dead simple configuration.
- Change mock responses with no reload.
- Query parameter-specific mocks with automatic fallback.
- Wildcard matching for mocks that only care about some query parameters.
- Mock-only services that never reach the network.
- Custom status codes and response headers per mock.

## Query Parameters

Moxxy supports returning different mock responses based on query parameters.
Query parameters are sorted alphabetically and appended to the filename after
the HTTP method, so parameter order in the URL doesn't matter.

### Example

Given this directory layout:

```
routes/
  api/
    users.get.json                              # GET /api/users (any or no query params)
    users.get.active=true&role=admin.json        # GET /api/users?role=admin&active=true
    search.get.q=hello.json                     # GET /api/search?q=hello
```

Requests are matched as follows:

| Request                                 | Resolved file                           |
| --------------------------------------- | --------------------------------------- |
| `GET /api/users`                        | `users.get.json`                        |
| `GET /api/users?role=admin&active=true` | `users.get.active=true&role=admin.json` |
| `GET /api/users?active=true&role=admin` | `users.get.active=true&role=admin.json` |
| `GET /api/users?role=editor`            | `users.get.json` (fallback)             |
| `GET /api/search?q=hello`               | `search.get.q=hello.json`               |

### Filename pattern

```
{path}.{method}.{sorted-query-params}.json    # query-specific mock
{path}.{method}.json                          # base mock (fallback)
```

When a request has query parameters, Moxxy resolves in this order:

1. the file matching the exact sorted query string,
2. the most specific matching [wildcard](#wildcards) file,
3. the base file without query parameters.

Existing mocks keep working with no changes. Requests with no query
parameters only ever use the base file.

## Wildcards

Embedding every query parameter in a filename gets brittle fast: if a mock
only varies by one parameter, changing any of the others stops it matching.
A `*` in the query portion of a filename matches any run of characters, so a
mock can pin down the parameters it cares about and ignore the rest.

```
routes/
  stash.get.accountName=*&realm=*&tabIndex=17.json   # any account, any realm, tab 17
  users.get.*&role=admin.json                        # any parameters, as long as role=admin
  search.get.*.json                                  # any query at all
```

Because parameters are sorted alphabetically before matching, write the
pattern in sorted order too, and use `*` for the runs of parameters you
don't care about.

### Precedence

An exact filename always wins over a wildcard, and any wildcard wins over
the base file. When several wildcard files match, the most specific one
wins:

1. fewer wildcards,
2. then more literal characters,
3. then alphabetical order (so resolution doesn't depend on directory read
   order).

Wildcards only apply to the query portion of a filename — not to the path
— and only for requests that actually have query parameters.

## Response metadata

By default a mock is served as `200 OK` with a JSON content type. To control
the status code or add response headers, drop a `.meta.json` sidecar next to
the mock: same filename, with `.json` replaced by `.meta.json`.

```
routes/
  stash.get.json          # the response body
  stash.get.meta.json     # its status and headers
```

```json
{
  "status": 429,
  "headers": {
    "Retry-After": "60",
    "X-Rate-Limit-Account": "5:10:60"
  }
}
```

Both fields are optional. A sidecar applies only to the file it sits next
to, so different query-specific or wildcard mocks on the same route can
return different statuses. A malformed sidecar is logged and ignored rather
than failing the request — the body is still served.

## Configuration

Each service is a directory under the Moxxy directory (`moxxy/` by default,
override with `--dir`) containing a `config.json` and a `routes/` tree.

```json
{
  "port": 3000,
  "proxy": { "host": "https://api.example.com/" }
}
```

| Field        | Description                                |
| ------------ | ------------------------------------------ |
| `port`       | Port this service listens on.              |
| `proxy.host` | Upstream to forward unmatched requests to. |

### Mock-only services

Set `proxy` to `false` (or leave it out) to serve mocks only. Unmatched
requests then get a `501` naming the files Moxxy looked for, instead of
being forwarded upstream:

```json
{
  "port": 3000,
  "proxy": false
}
```

```json
{
  "error": "No mock file matched this request and proxying is disabled.",
  "method": "GET",
  "path": "/search",
  "tried": ["search.get.q=test.json", "search.get.json"]
}
```

This matters when the upstream is a real service you'd rather not hit by
accident — with proxying on, a single mistyped query parameter silently
sends the request, credentials and all, to production.
