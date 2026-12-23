import assert from "node:assert/strict";
import { createRequire } from "node:module";
import * as Effect from "effect/Effect";
import { type PoppyConfigError, type PoppyMiddleware } from "effect-poppy";
import worker from "./worker.ts";

const require = createRequire(import.meta.url);
const cjs: typeof import("effect-poppy") = require("effect-poppy");
const cjsEffect: typeof import("effect/Effect") = require("effect/Effect");
const HttpRouter: typeof import("effect/http/HttpRouter") = require("effect/http/HttpRouter");
const invalid: Effect.Effect<PoppyMiddleware, PoppyConfigError> = cjs.poppy({
  organization: { name: "", domain: "example.test" },
});
assert.ok(Effect.runSync(Effect.flip(invalid)) instanceof cjs.PoppyConfigError);
const organization = { name: "Example", domain: "example.test" };
const publish = cjsEffect.runSync(cjs.poppy({ organization }));
const { handler: cjsHandler, dispose } = HttpRouter.toWebHandler(
  HttpRouter.middleware(publish, { global: true }),
  { disableLogger: true },
);
for (const handle of [worker.fetch, cjsHandler]) {
  const response = await handle(new Request("https://example.test/.well-known/poppy.json"));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { protocol_version: "1.0", organization, web: {} });
}
await dispose();
console.log(
  `${process.versions.bun ? "Bun " + process.versions.bun : "Node " + process.version}: packed consumer passed`,
);
