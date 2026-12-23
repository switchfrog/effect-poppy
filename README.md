# effect-poppy

Effect 4 (`effect/http/HttpRouter`) middleware for [Personal Agent Protocol (Poppy 1.0)](https://personalagentprotocol.org/docs/1.0/spec#discovery) discovery (`/.well-known/poppy.json`) and [RFC 9728](https://www.rfc-editor.org/rfc/rfc9728) OAuth 2.0 protected resource metadata (`/.well-known/oauth-protected-resource`), including MCP and OpenAPI endpoints.

A static `poppy.json` in `public/` leaks your production domain on staging and preview URLs, and SPA catch-alls routinely answer missing OAuth metadata routes with `200 text/html` where personal agents expect a JSON `404`. `effect-poppy` validates your public declarations once at startup, prebuilds the JSON per allowed host, and leaves every other route to your router.

```sh
npm install effect@^4.2.1 effect-poppy
```

Requires `effect` `^4.2.1` (`effect/http`, not Effect 3's `@effect/platform`) on Node.js `>=22.18`, Bun, or Cloudflare Workers (`workerd`). `effect-poppy` ships both ESM and CommonJS; `effect` 4 itself is ESM-only, so requiring it from CommonJS on Node uses built-in `require(esm)` (on by default in Node `>=22.18`).

## Quick start

Compile the middleware once at startup, register it globally with `HttpRouter.middleware(withPoppy, { global: true })`, merge your routes with `Layer.merge`, and turn the layer into a Fetch handler with `HttpRouter.toWebHandler`:

```ts
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { poppy, type PoppyOptions } from "effect-poppy";

const config = {
  organization: { name: "Example", domain: "example.com" },
} satisfies PoppyOptions;

const withPoppy = Effect.runSync(poppy(config));

const layer = Layer.merge(
  HttpRouter.middleware(withPoppy, { global: true }),
  HttpRouter.add("GET", "/", HttpServerResponse.text("ok")),
);

export const { handler, dispose } = HttpRouter.toWebHandler(layer, {
  disableLogger: true,
});

async function main() {
  try {
    const res = await handler(
      new Request("https://example.com/.well-known/poppy.json"),
    );
    console.log(res.status, await res.json());
  } finally {
    await dispose();
  }
}

void main();
```

That in-memory request logs `200` with `{ protocol_version: "1.0", web: {}, organization: { name: "Example", domain: "example.com" } }`, where `web: {}` advertises signed-out browsing. On Cloudflare Workers or Bun, call `HttpRouter.toWebHandler` once at module scope and export `{ fetch: (request: Request) => handler(request) }`.

Against a local HTTP server listening on port 3000, send the configured `Host` header or you'll get a JSON `404`:

```sh
curl -i -H 'Host: example.com' http://127.0.0.1:3000/.well-known/poppy.json
```

Don't omit `{ global: true }`—without it, `HttpRouter.middleware` only wraps matched routes, so `/.well-known/poppy.json` fails with `RouteNotFound` before `withPoppy` runs. Don't pass `withPoppy` via `{ middleware: withPoppy }` on `HttpRouter.toWebHandler` or `HttpRouter.serve` either (that outer server hook runs after `RouteNotFound` has already become an empty `404` and ignores response replacements), and mount it on your root router rather than under an `/api` prefix.

## Typed config failures

`poppy(options)` validates and freezes your configuration once at startup as `Effect.Effect<PoppyMiddleware, PoppyConfigError>`. `error.field` names the bad path (like `"oauth.issuer"`), and `error.message` includes it. Unwrap `poppy(config)` with `Effect.runSync` or `Layer.unwrap` before calling `HttpRouter.middleware` so `PoppyMiddleware` keeps its generic signature instead of widening your router's service requirements:

```ts
const poppyLayer = Layer.unwrap(
  poppy(config).pipe(
    Effect.map((withPoppy) => HttpRouter.middleware(withPoppy, { global: true })),
    Effect.catchTag("PoppyConfigError", (error) =>
      Effect.logWarning(error.message).pipe(Effect.as(Layer.empty)),
    ),
  ),
);
```

Keep secrets out of `PoppyOptions`—everything in these documents is public JSON. Use plain data and exact `https://` URLs without fragments or dot segments.

## Metadata fallback vs. SPA catch-alls

Agents check `/.well-known/oauth-protected-resource` even when you don't offer sign-in. A JSON `404` (`{"error":"not_found"}`) means "no OAuth issuer"; a `200 OK` full of your SPA's HTML shell tells the agent your metadata is corrupt.

Without `oauth` or `supabaseUrl`, `withPoppy` runs your router first on `/.well-known/oauth-protected-resource` and converts only an isolated `RouteNotFound` into a JSON `404`, preserving explicit metadata routes and typed application errors. If a catch-all like `HttpRouter.add("GET", "/*", ...)` serves HTML instead, pass `manageOAuthRoute: true` to claim the path up front.

With `oauth` or `supabaseUrl`, `manageOAuthRoute` defaults to `true` and claims the metadata routes. To keep your own RFC 9728 route, set `manageOAuthRoute: false` and publish `scopes_supported` there instead.

## OAuth, MCP, and APIs

```ts
const withPoppy = Effect.runSync(
  poppy({
    organization: { name: "Example", domain: "example.com", logo_uri: "https://example.com/logo.png" },
    web: { browser_session_endpoint: "https://example.com/join" },
    apis: [
      { type: "mcp", url: "https://example.com/mcp", description: "Catalog and orders" },
      { type: "openapi", url: "https://api.example.com/openapi.json", description: "Order lookup" },
    ],
    oauth: {
      issuer: "https://auth.example.com",
      scopes_supported: ["orders:read", "poppy:browser-sign-in"],
      scopes: {
        "orders:read": "Read order history",
        "poppy:browser-sign-in": "Use the website with the permissions you approve",
      },
      scope_hints: { "orders:read": { changes: "none", personal_data: true } },
      resourcePaths: ["/v1/orders"],
    },
  } satisfies PoppyOptions),
);
```

This adds `auth` to `/.well-known/poppy.json` and serves `resource`, `authorization_servers`, and `scopes_supported` at `/.well-known/oauth-protected-resource`. When `manageOAuthRoute` is `true`, same-host `mcp` APIs automatically get subpath metadata such as `/.well-known/oauth-protected-resource/mcp` (same-host MCP URLs need a lowercase host, no query string, and no trailing slash at the root), alongside any `oauth.resourcePaths` like `/.well-known/oauth-protected-resource/v1/orders`.

Your authorization server's metadata must list each protected resource URL (such as `https://example.com`, no trailing slash) in `protected_resources`. Set `oauth.disabled: true` (without `scopes_supported`, `scopes`, or `scope_hints`) to keep the issuer listed while turning off agent sign-in, or pass `supabaseUrl: "https://project.supabase.co"` instead of `oauth.issuer` to derive `https://project.supabase.co/auth/v1`.

`effect-poppy` exports `poppy`, `PoppyConfigError`, `type PoppyMiddleware`, and `type PoppyOptions`:

| Option | Details |
| --- | --- |
| `organization` | Required `{ name, domain, logo_uri? }`. |
| `hosts` | `readonly string[]` replacing `[organization.domain]`; rewrites `organization.domain` and OAuth `resource` per matched host. |
| `enabled` | `true` by default; `false` returns JSON `404` on all managed routes. |
| `manageOAuthRoute` | Defaults to `true` when `oauth` or `supabaseUrl` is set, `false` otherwise. |
| `web` | `{ browser_session_endpoint?, disabled?, unscoped? }`. `disabled: true` requests API/agent-only access (requires `apis` or `agent`, no join URL); `unscoped: true` marks full-account browser sign-in (requires `browser_session_endpoint`). |
| `apis` | `readonly { type, url, description }[]` (`type` is `"openapi"` or `"mcp"`). |
| `oauth` / `supabaseUrl` | `{ issuer, disabled?, scopes_supported?, scopes?, scope_hints?, resourcePaths? }`, or `supabaseUrl` (derives `<origin>/auth/v1` as `issuer`). |
| `auth` | Separate `{ scopes?, scope_hints? }`; auto-merges declared, `poppy:browser-sign-in`, and `mediated-sign-in` v1 scopes into `scopes_supported`. |
| `agent` | `{ protocols: readonly { type, endpoint, description, access? }[] }` (`access` is `"session"` or `"signed_in"` on `"poppy"` protocols). |
| `tasks` | `{ endpoint }` (`https://` URL). |
| `extensions` | Versioned extension arrays keyed by standard name or `<domain>/<name>`. |
| `supported_versions` | Map of other `"major.minor"` versions to distinct `https://` URLs on a single serving host. |

## Hosts, Node servers, and limits

`organization.domain` and `hosts` entries must be dotted ASCII hostnames or canonical IPv4 addresses without `https://`, a path, or `:443` (`localhost` and `0.0.0.0` are rejected; non-443 ports like `127.0.0.1:3000` or `shop.example.com:8443` work).

Preserve `Host` at your reverse proxy. `effect-poppy` ignores `X-Forwarded-Host` and `Forwarded`, requires any `Host` header on a Web `Request` to match `request.url`'s authority, and inspects raw `req.headersDistinct.host` on Node so duplicate `Host` lines fail closed to a JSON `404`.

On Node with `@effect/platform-node`, list `HttpRouter.middleware(withPoppy, { global: true })` **first** in `Layer.mergeAll` so `withPoppy` wraps the outside of the router and runs before `HttpRouter.cors()`, `HttpMiddleware.xForwardedHeaders()`, or auth layers (when piping a raw `HttpEffect` directly, put `withPoppy` **last** in `app.pipe(..., withPoppy)` for the same outer wrap):

```ts
import { createServer } from "node:http";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerResponse from "effect/http/HttpServerResponse";
import { poppy } from "effect-poppy";

const withPoppy = Effect.runSync(
  poppy({ organization: { name: "Example", domain: "example.com" } }),
);

const app = Layer.mergeAll(
  HttpRouter.middleware(withPoppy, { global: true }),
  HttpRouter.cors({ allowedOrigins: ["https://app.example.com"] }),
  HttpRouter.add("GET", "/", HttpServerResponse.text("ok")),
);

const server = HttpRouter.serve(app).pipe(
  Layer.provide(NodeHttpServer.layer(createServer, { port: 3000 })),
);

NodeRuntime.runMain(Layer.launch(server));
```

Every managed response sets `Cache-Control: no-store`, `Vary: Host`, and `X-Content-Type-Options: nosniff`. `no-store` prevents shared caches from storing a `Set-Cookie` header with public JSON if an outer layer sets cookies, though you should still keep `withPoppy` outside session and auth middleware—discovery shouldn't start a session just to explain how to start a session.

`effect-poppy` only publishes metadata—your app still issues and verifies tokens, serves any APIs or agents you advertise, and runs browser join flows. Managed routes answer exact `GET` and `HEAD` paths (`405` with `Allow: GET, HEAD` on other methods, JSON `404` on query strings or trailing slashes), so keep `/.well-known/*` out of HTML catch-alls. All `hosts` share one configuration; `supported_versions` and UCP Ask (advertising the `ucp` conversation protocol at `/.well-known/ucp` alongside `extensions.ucp`) require a single serving host.

## Development

`npm test` builds `dist/` and runs TypeScript tests on Node.js 24 (`node --test tests/*.spec.ts`) against the 50 config vectors in `../poppy-conformance` (or `POPPY_CONFORMANCE`):

```sh
npm ci --ignore-scripts
npm run typecheck
npm test
```

`npm run conformance` runs live HTTP and HTTPS checks (`scripts/conformance.ts`) with `openssl` against a built conformance checkout; `npm run verify:package` runs `build`, `publint`, `attw`, and packed consumer checks (`scripts/pack.ts`) across TypeScript 7, Node 24, Bun, and `workerd`.

[MIT](LICENSE)
