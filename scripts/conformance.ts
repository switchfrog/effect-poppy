import { execFile, execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createSecureServer } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as HttpRouter from "effect/http/HttpRouter";
import * as Response from "effect/http/HttpServerResponse";
import * as Effect from "effect/Effect";
import { poppy } from "effect-poppy";

const suite = process.env.POPPY_CONFORMANCE ?? "../poppy-conformance";
const dir = mkdtempSync(join(tmpdir(), "effect-poppy-"));
const key = join(dir, "key.pem");
const cert = join(dir, "cert.pem");

function run(mode: string, tls: boolean, official = false) {
  return Effect.gen(function* () {
    const server = yield* NodeHttpServer.make(
      () =>
        tls
          ? createSecureServer({ key: readFileSync(key), cert: readFileSync(cert) })
          : createServer(),
      { host: "127.0.0.1", port: 0 },
    );
    if (server.address._tag !== "InetAddressV4") return yield* Effect.die("Expected TCP");
    const domain = `127.0.0.1:${server.address.port}`;
    const issuer = `https://${domain}`;
    const url = `${tls ? "https" : "http"}://${domain}`;
    const hosts = official
      ? [domain]
      : ["example.test", "www.example.test", "shop.example.test:8443"];
    const middleware = yield* poppy({
      organization: { name: "Example", domain },
      hosts,
      oauth:
        mode === "none"
          ? undefined
          : {
              issuer,
              ...(mode === "disabled"
                ? { disabled: true }
                : {
                    scopes: { read: "Read the catalog" },
                    scopes_supported: ["read"],
                  }),
            },
    });
    const router = yield* HttpRouter.make;
    yield* router.add(
      "GET",
      "/.well-known/oauth-authorization-server",
      Response.jsonUnsafe({
        issuer,
        protected_resources: hosts.map((host) => `https://${host}`),
        token_endpoint: issuer + "/token",
        revocation_endpoint: issuer + "/revoke",
        authorization_endpoint: issuer + "/authorize",
        grant_types_supported: ["refresh_token", "authorization_code"],
        response_types_supported: ["code"],
      }),
    );
    yield* server.serve(middleware(router.asHttpEffect()));
    const check = (...args: string[]) =>
      Effect.promise(async () => {
        const { stdout } = await promisify(execFile)(
          process.execPath,
          [
            join(suite, "dist/cli.js"),
            "--url",
            url,
            "--oauth",
            mode,
            ...(mode === "none" ? [] : ["--issuer", issuer]),
            ...args,
          ],
          {
            env: { ...process.env, NODE_EXTRA_CA_CERTS: cert, POPPY_VALIDATOR_ALLOW_PRIVATE: "1" },
          },
        );
        console.log(`${tls ? "HTTPS" : "HTTP"} ${mode}: ${stdout.trim()}`);
      });
    if (official) yield* check("--run-official-validator");
    else yield* check("--host", hosts[0], "--allow-host", hosts[1], "--allow-host", hosts[2]);
  }).pipe(Effect.scoped);
}

try {
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "1",
      "-subj",
      "/CN=127.0.0.1",
      "-addext",
      "subjectAltName=IP:127.0.0.1",
      "-keyout",
      key,
      "-out",
      cert,
    ],
    { stdio: "ignore" },
  );
  for (const mode of ["none", "configured", "disabled"]) {
    await Effect.runPromise(run(mode, false));
    await Effect.runPromise(run(mode, true));
    if (process.env.POPPY_VALIDATOR) await Effect.runPromise(run(mode, true, true));
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}
