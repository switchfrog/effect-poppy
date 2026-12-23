import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import * as Effect from "effect/Effect";
import { poppy, PoppyConfigError, type PoppyOptions } from "effect-poppy";

const suite = process.env.POPPY_CONFORMANCE ?? "../poppy-conformance";
const { vectors }: { vectors: { id: string; config: PoppyOptions; valid: boolean }[] } = JSON.parse(
  readFileSync(join(suite, "vectors/config-vectors.json"), "utf8"),
);

assert.equal(vectors.length, 50);
assert.equal(new Set(vectors.map(({ id }) => id)).size, 50);
for (const { id, config, valid } of vectors) {
  test(id, () => {
    const result = Effect.runSync(Effect.result(poppy(config)));
    assert.equal(result._tag, valid ? "Success" : "Failure");
    if (result._tag === "Failure") assert.ok(result.failure instanceof PoppyConfigError);
  });
}
