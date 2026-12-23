import assert from "node:assert/strict";
import { test } from "node:test";
import * as Effect from "effect/Effect";
import { poppy, PoppyConfigError, type PoppyOptions } from "effect-poppy";

const organization = { name: "Shop", domain: "example.test" };
const issuer = "https://auth.example.test";
const protocol = { type: "poppy", endpoint: issuer, description: "Support", access: "signed_in" };

for (const [field, values] of Object.entries({
  "organization.domain": [
    "127.1",
    "0177.0.0.1",
    "256.0.0.1",
    "0x7f.0.0.1",
    "1.2.3.09",
    "example.test:443:443",
  ].map((domain) => ({ organization: { ...organization, domain } })),
  hosts: [{ hosts: [] }, { hosts: new Array(2) }, { hosts: ["example.test:123:443"] }],
  "oauth.issuer": [":443", "?", "#", "/a/%2e./b", "/bad%"].map((suffix) => ({
    oauth: { issuer: issuer + suffix },
  })),
  "apis[0].url": [{ apis: [{ type: "mcp", url: issuer + "/mcp#fragment", description: "Shop" }] }],
  "agent.protocols[0].access": [
    { agent: { protocols: [protocol] } },
    { agent: { protocols: [protocol] }, oauth: { issuer, disabled: true } },
  ],
  "oauth.scope_hints": [
    { oauth: { issuer, scope_hints: { read: { changes: "sometimes", personal_data: false } } } },
  ],
  extensions: [NaN, Infinity, () => true, new Date(), new Array(1)].map((data) => ({
    extensions: { "example.test/gift": [{ version: "1", data }] },
  })),
  supported_versions: [
    { supported_versions: { "0.8": "https://example.test/.well-known/poppy.json" } },
    { supported_versions: { "0.8": "https://example.test/v", "0.9": "https://example.test/v" } },
  ],
})) {
  test(`rejects invalid ${field} through the error channel`, () => {
    for (const value of values) {
      const error = Effect.runSync(Effect.flip(poppy({ organization, ...value } as PoppyOptions)));
      assert.ok(error instanceof PoppyConfigError);
      assert.equal(error._tag, "PoppyConfigError");
      assert.ok(error.field.startsWith(field), error.message);
    }
  });
}

test("version links compare URL paths literally", () => {
  const supported_versions = { "0.8": "https://example.test/.well-known/%70oppy.json" };
  assert.equal(typeof Effect.runSync(poppy({ organization, supported_versions })), "function");
});
