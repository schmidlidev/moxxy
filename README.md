# Moxxy

Moxxy is a mock and a proxy for developing against APIs that may or may not exist.
With Moxxy you can mock responses to specific requests and proxy all other requests to a live service.

## Features

- Mock/Proxy multiple services simultaneously.
- Dead simple configuration.
- Change mock responses with no reload.
- Query parameter-specific mocks with automatic fallback.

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

When a request has query parameters, Moxxy first looks for a file matching
the exact sorted query string. If none exists, it falls back to the base
file without query parameters — so your existing mocks continue to work
with no changes.
