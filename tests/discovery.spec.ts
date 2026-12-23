import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { connect as connectHttp2, createServer as createHttp2Server } from "node:http2";
import { connect } from "node:net";
import { text } from "node:stream/consumers";
import { test } from "node:test";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as HttpEffect from "effect/http/HttpEffect";
import * as HttpMiddleware from "effect/http/HttpMiddleware";
import * as HttpRouter from "effect/http/HttpRouter";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import { HttpServerError, RouteNotFound } from "effect/http/HttpServerError";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as Response from "effect/http/HttpServerResponse";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import { poppy, type PoppyOptions } from "effect-poppy";

const organization = { name: "Café", domain: "example.test" };
const issuer = "https://accounts.example.test/tenant";
const discovery = "/.well-known/poppy.json";
const metadata = "/.well-known/oauth-protected-resource";

test("Fetch retains a public :80 Host across an HTTP hop", async () => {
  const publish = Effect.runSync(poppy({ organization, hosts: ["example.test:80"] }));
  const handle = HttpEffect.toWebHandler(publish(Effect.die("unexpected route")));
  for (const [origin, status] of [
    ["http://example.test", 200],
    ["https://example.test", 404],
    ["http://other.test", 404],
  ] as const) {
    const response = await handle(
      new Request(origin + discovery, { headers: { host: "example.test:80" } }),
    );
    assert.equal(response.status, status);
  }
});

test("HTTP/2 authority must agree with an explicit Host", async (t) => {
  const publish = Effect.runSync(
    poppy({ organization, hosts: [organization.domain, "other.test"] }),
  );
  const scope = Effect.runSync(Scope.make());
  t.after(() => Effect.runPromise(Scope.close(scope, Exit.void)));
  const handler = Effect.runSync(
    NodeHttpServer.makeHandler(publish(Effect.die("unexpected route")), { scope }),
  );
  const server = createHttp2Server().on("request", handler).listen(0, "127.0.0.1");
  t.after(() => server.close());
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const session = connectHttp2(`http://127.0.0.1:${address.port}`);
  t.after(() => session.destroy());
  for (const [host, status] of [
    [undefined, 200],
    ["other.test", 404],
  ] as const) {
    const stream = session.request({ ":path": discovery, ":authority": organization.domain, host });
    stream.resume();
    const [response] = await once(stream, "response");
    assert.equal(response[":status"], status);
  }
});

test("Node rejects duplicate Host lines before publishing either document", async (t) => {
  const publish = Effect.runSync(poppy({ organization, oauth: { issuer } }));
  const scope = Effect.runSync(Scope.make());
  t.after(() => Effect.runPromise(Scope.close(scope, Exit.void)));
  const handler = Effect.runSync(
    NodeHttpServer.makeHandler(publish(Effect.die("unexpected route")), { scope }),
  );
  const server = createServer(handler);
  t.after(() => server.close());
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected TCP listener");
  const { port } = address;
  for (const path of [discovery, metadata]) {
    for (const second of ["unlisted.test", organization.domain]) {
      const socket = connect(port, "127.0.0.1");
      socket.write(
        `GET ${path} HTTP/1.1\r\nHost: example.test\r\nhOsT: ${second}\r\nConnection: close\r\n\r\n`,
      );
      const [headers, body] = (await text(socket)).split("\r\n\r\n");
      assert.match(headers, /^HTTP\/1\.1 404 /);
      assert.match(headers, /^cache-control: no-store\r?$/im);
      assert.match(headers, /^content-type: application\/json/im);
      assert.deepEqual(JSON.parse(body), { error: "not_found" });
    }
  }
});

test("a live Node server keeps app-owned metadata and CORS off discovery", () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.gen(function* () {
        const server = yield* NodeHttpServer.make(() => createServer(), {
          host: "127.0.0.1",
          port: 0,
        });
        const address = server.address;
        assert.equal(address._tag, "InetAddressV4");
        const domain = `127.0.0.1:${address.port}`;
        const publish = yield* poppy({ organization: { ...organization, domain } });
        const router = yield* HttpRouter.make;
        yield* router.add("GET", metadata, Response.text("owned"));
        yield* server.serve(
          router
            .asHttpEffect()
            .pipe(
              HttpMiddleware.cors({ allowedOrigins: ["https://client.test"] }),
              publish,
              Effect.map(Response.setCookieUnsafe("session", "example")),
            ),
        );
        yield* Effect.promise(async () => {
          const url = `http://${domain}`;
          assert.equal(await (await fetch(url + metadata)).text(), "owned");
          const get = await fetch(url + discovery, { headers: { origin: "https://client.test" } });
          assert.equal(get.headers.get("vary"), "Host");
          assert.match(get.headers.get("set-cookie")!, /session=example/);
          assert.equal(get.headers.get("cache-control"), "no-store");
          assert.equal(get.status, 200);
          await get.text();
          const options = await fetch(url + discovery, { method: "OPTIONS" });
          assert.equal(options.status, 405);
          await options.text();
        });
      }),
    ),
  ));

test("a route miss alongside an app failure is not a clean 404", async () => {
  const middleware = Effect.runSync(poppy({ organization }));
  const app = Effect.flatMap(HttpServerRequest, (request) =>
    Effect.failCause(
      Cause.combine(
        Cause.fail(new HttpServerError({ reason: new RouteNotFound({ request }) })),
        Cause.fail("failure"),
      ),
    ),
  ).pipe(
    middleware,
    Effect.catchCause((cause) => Effect.succeed(Response.text(String(cause.reasons.length)))),
  );
  const handle = HttpEffect.toWebHandler(app);
  assert.equal(await (await handle(new Request("https://example.test" + metadata))).text(), "2");
});

test("UCP profile identity uses the exact serving host and path", async () => {
  const protocol = {
    type: "ucp",
    endpoint: "https://example.test/.well-known/ucp",
    description: "Shop",
  };
  const get = serve({ agent: { protocols: [protocol] }, extensions: { ucp: [{ version: "1" }] } });
  assert.equal((await get(discovery)).status, 200);
  for (const endpoint of ["https://EXAMPLE.test/.well-known/ucp", protocol.endpoint + "X"]) {
    const error = Effect.runSync(
      Effect.flip(
        poppy({
          organization,
          agent: { protocols: [{ ...protocol, endpoint }] },
          extensions: { ucp: [{ version: "1" }] },
        }),
      ),
    );
    assert.equal(error.field, "agent.protocols[0].endpoint");
  }
});

function serve(options: Partial<PoppyOptions> = {}, router = Effect.runSync(HttpRouter.make)) {
  const middleware = Effect.runSync(poppy({ organization, ...options }));
  const handle = HttpEffect.toWebHandler(middleware(router.asHttpEffect()));
  return (path: string, method = "GET", headers = {}) =>
    handle(new Request("https://example.test" + path, { method, headers }));
}

test("serializes the full declaration once and keeps metadata separate", async () => {
  const scopes = { read: "View orders" };
  const endpoint = "https://example.test/agent";
  const features = { gift: [true, 2, null] };
  const options = {
    supported_versions: { "0.9": "https://example.test/old" },
    web: { unscoped: true, browser_session_endpoint: "https://example.test/join" },
    apis: [{ type: "mcp", url: "https://example.test/mcp", description: "Order lookup" }],
    agent: {
      protocols: [{ type: "poppy", endpoint, description: "Support", access: "signed_in" }],
    },
    tasks: { endpoint: "https://example.test/tasks" },
    extensions: { "example.test/gift": [{ version: "1", features }] },
  } as const;
  const auth = {
    issuer,
    scopes,
    scope_hints: { read: { changes: "none", personal_data: true } },
  } as const;
  const get = serve({ ...options, oauth: { ...auth, scopes_supported: ["read", "read"] } });
  const expected = structuredClone({ ...options, protocol_version: "1.0", organization, auth });
  scopes.read = "Changed";
  features.gift[0] = false;
  const response = await get(discovery);
  assert.deepEqual(await response.json(), expected);
  assert.deepEqual(await (await get(metadata)).json(), {
    resource: "https://example.test",
    authorization_servers: [issuer],
    scopes_supported: ["read"],
  });
});

test("global middleware serves resource paths and rejects a conflicting Fetch Host", async (t) => {
  const publish = Effect.runSync(
    poppy({
      organization,
      apis: [{ type: "mcp", url: "https://example.test/mcp", description: "Catalog" }],
      oauth: { issuer, resourcePaths: ["/orders"] },
    }),
  );
  const { handler, dispose } = HttpRouter.toWebHandler(
    HttpRouter.middleware(publish, { global: true }),
    { disableLogger: true },
  );
  t.after(dispose);
  for (const path of ["/mcp", "/orders"]) {
    const url = "https://example.test" + metadata + path;
    const response = await handler(new Request(url));
    assert.deepEqual(await response.json(), {
      resource: "https://example.test" + path,
      authorization_servers: [issuer],
    });
    const other = await handler(
      new Request("https://other.test" + metadata + path, {
        headers: { host: "example.test" },
      }),
    );
    assert.equal(other.status, 404);
    assert.deepEqual(await other.json(), { error: "not_found" });
  }
});

for (const path of [discovery, metadata]) {
  test(`${path}: methods, UTF-8 length and precondition order`, async () => {
    const request = serve({ oauth: { issuer, scopes_supported: [] } });
    const response = await request(path);
    const text = await response.text();
    assert.ok(!text.includes("scopes_supported"));
    assert.equal(response.headers.get("vary"), "Host");
    assert.equal(response.headers.get("x-content-type-options"), "nosniff");
    const head = await request(path, "HEAD");
    assert.equal(head.headers.get("content-length"), String(Buffer.byteLength(text)));
    assert.equal(await head.text(), "");
    for (const method of ["GET", "HEAD"]) {
      for (const [match, none, status] of [
        ["*", "*", 304],
        ['"missing"', "*", 412],
        ["*", '"old"', 200],
      ] as const) {
        const result = await request(path, method, { "if-match": match, "if-none-match": none });
        assert.equal(result.status, status);
        if (status === 304 || method === "HEAD") assert.equal(await result.text(), "");
      }
    }
    for (const method of ["POST", "PUT", "DELETE", "OPTIONS", "PATCH"]) {
      const result = await request(path, method, { "if-none-match": "*" });
      assert.equal(result.status, 405);
      assert.equal(result.headers.get("allow"), "GET, HEAD");
      assert.equal(result.headers.get("cache-control"), "no-store");
    }
  });

  test(`${path}: reject queries, disabled publishing and untrusted Host`, async () => {
    const get = serve({ oauth: { issuer }, hosts: ["shop.example.test:8443"] });
    for (const response of [
      await get(path),
      await get(path, "POST", { host: "shop.example.test:8443:443" }),
      await get(path + "?preview", "GET", { host: "shop.example.test:8443" }),
      await serve({ oauth: { issuer }, enabled: false })(path),
    ]) {
      assert.equal(response.status, 404);
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.deepEqual(await response.json(), { error: "not_found" });
    }
  });
}

test("respects app metadata, including catch-alls, unless explicitly reserved", async () => {
  const router = Effect.runSync(HttpRouter.make);
  Effect.runSync(router.add("GET", metadata, Response.text("owned")));
  Effect.runSync(router.add("GET", "/*", Response.text("spa")));
  for (const options of [{}, { oauth: { issuer }, manageOAuthRoute: false }]) {
    const request = serve(options, router);
    assert.equal(await (await request(metadata)).text(), "owned");
    assert.equal(await (await request("/other")).text(), "spa");
    assert.equal((await request(discovery)).status, 200);
  }
  const fallback = Effect.runSync(HttpRouter.make);
  Effect.runSync(fallback.add("GET", "/*", Response.text("spa")));
  assert.equal(await (await serve({}, fallback)(metadata)).text(), "spa");
  for (const request of [serve(), serve({ manageOAuthRoute: true }, fallback)]) {
    const response = await request(metadata);
    assert.equal(response.status, 404);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(await response.json(), { error: "not_found" });
  }
});

test("does not mask typed application failures", async () => {
  const middleware = Effect.runSync(poppy({ organization }));
  const app = Effect.fail("application failure").pipe(
    middleware,
    Effect.catch((message) => Effect.succeed(Response.text(message, { status: 503 }))),
  );
  const handle = HttpEffect.toWebHandler(app);
  const error = await handle(new Request("https://example.test" + metadata));
  assert.equal(error.status, 503);
  assert.equal(await error.text(), "application failure");
});
