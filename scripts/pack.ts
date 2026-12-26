import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";

import { join, resolve } from "node:path";
import { get } from "node:http";
import { text } from "node:stream/consumers";
import { build } from "esbuild";
import { Miniflare } from "miniflare";

const archive = resolve(
  execFileSync("npm", ["pack", "--ignore-scripts", "--silent"], { encoding: "utf8" }).trim(),
);
execFileSync("publint", ["--strict", archive], { stdio: "inherit" });
execFileSync("attw", [archive], { stdio: "inherit" });
const cwd = mkdtempSync(join(tmpdir(), "effect-poppy-consumer-"));
try {
  const run = (cmd: string, ...args: string[]) =>
    execFileSync(cmd, args, { cwd, stdio: "inherit" });
  writeFileSync(join(cwd, "package.json"), '{"private":true,"type":"module"}');
  copyFileSync("consumer/smoke.ts", join(cwd, "smoke.ts"));
  copyFileSync("consumer/worker.ts", join(cwd, "worker.ts"));
  run(
    "npm",
    "install",
    "--ignore-scripts",
    "--no-save",
    "effect@4.2.2",
    ...(process.env.POPPY_CORE_TARBALL ? [resolve(process.env.POPPY_CORE_TARBALL)] : []),
    "@types/node@26.6.12",
    archive,
  );
  run(
    "tsc",
    "--strict",
    "--types",
    "node",
    "--noEmit",
    "--rewriteRelativeImportExtensions",
    "--module",
    "NodeNext",
    "smoke.ts",
  );
  run("bun", "smoke.ts");
  run("node", "smoke.ts");
  const bundle = await build({
    absWorkingDir: cwd,
    entryPoints: ["worker.ts"],
    bundle: true,
    format: "esm",
    write: false,
  });
  const worker = new Miniflare({
    host: "127.0.0.1",
    cf: false,
    telemetry: { enabled: false },
    workers: [
      {
        config: {
          name: "poppy",
          compatibilityDate: "2026-12-10",
          manifest: {
            mainModule: "worker.js",
            modules: { "worker.js": { type: "esm", contents: bundle.outputFiles[0].text } },
          },
        },
      },
    ],
  });
  try {
    // dispatchFetch replaces Host with the loopback listener's address.
    const url = new URL("/.well-known/poppy.json", await worker.ready);
    const response = await new Promise<import("node:http").IncomingMessage>((resolve, reject) => {
      get(url, { headers: { host: "example.test" } }, resolve).on("error", reject);
    });
    const body = await text(response);
    if (response.statusCode !== 200 || JSON.parse(body).organization.domain !== "example.test")
      throw new Error(body);
    console.log("workerd: discovery passed");
  } finally {
    await worker.dispose();
  }
} finally {
  rmSync(cwd, { recursive: true, force: true });
}
