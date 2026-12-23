import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import { isHttpServerError } from "effect/http/HttpServerError";
import { HttpServerRequest } from "effect/http/HttpServerRequest";
import * as Response from "effect/http/HttpServerResponse";
import {
  createResponder,
  metadataPath,
  parseOptions,
  PoppyConfigError,
  type PoppyOptions,
} from "poppy-core";

export { PoppyConfigError, type PoppyOptions };

type App<E, R> = Effect.Effect<Response.HttpServerResponse, E, R>;
export type PoppyMiddleware = <E, R>(app: App<E, R>) => App<E, R | HttpServerRequest>;

function authorities({ source, headers }: HttpServerRequest) {
  if (source instanceof Request) {
    const url = new URL(source.url);
    const host = source.headers.get("host") ?? url.host;
    // URL drops the default port on HTTP hops, even if :80 identifies a distinct public host.
    const httpDefault = url.protocol === "http:" && host.toLowerCase() === `${url.host}:80`;
    return { host, authority: httpDefault ? undefined : url.host };
  }
  // Node's headers discard duplicate Host lines; Effect replaces HTTP/2 Host with :authority.
  const node = source as {
    headersDistinct?: Record<string, string[]>;
    headers?: { host?: string };
  };
  const host = node.headersDistinct
    ? node.headersDistinct.host
    : (node.headers?.host ?? headers.host);
  return { host, authority: headers.host };
}

function middleware(options: PoppyOptions): PoppyMiddleware {
  const config = parseOptions(options);
  const fallback = !config.manageOAuthRoute && options.manageOAuthRoute === undefined;
  const core = createResponder(fallback ? { ...config, manageOAuthRoute: true } : config);

  return (app) =>
    Effect.flatMap(HttpServerRequest, (request) => {
      if (!request.url.startsWith("/.well-known/")) return app;
      const { url, method, headers } = request;
      const [path, query] = url.split("?", 2);
      const result = core.respond({
        path,
        // Effect suppresses HEAD bodies on the wire and computes Content-Length from the GET body.
        method: method === "HEAD" ? "GET" : method,
        ...(query !== undefined ? { host: undefined } : authorities(request)),
        ifMatch: headers["if-match"],
        ifNoneMatch: headers["if-none-match"],
      });
      if (!result) return app;
      const reply = Effect.succeed(
        result.body === null ? Response.empty(result) : Response.text(result.body, result),
      );
      if (!fallback || path !== metadataPath) return reply;
      return Effect.catchCause(app, (cause) => {
        const [reason] = cause.reasons;
        return cause.reasons.length === 1 &&
          Cause.isFailReason(reason) &&
          isHttpServerError(reason.error) &&
          reason.error.reason._tag === "RouteNotFound"
          ? reply
          : Effect.failCause(cause);
      });
    });
}

/** Compile at startup, then install with HttpRouter.middleware(..., { global: true }). */
export const poppy = (options: PoppyOptions): Effect.Effect<PoppyMiddleware, PoppyConfigError> =>
  Effect.try({
    try: () => middleware(options),
    catch: (error) =>
      error instanceof PoppyConfigError
        ? error
        : new PoppyConfigError("poppy", "Expected plain, acyclic configuration data"),
  });
