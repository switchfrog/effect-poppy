import * as HttpRouter from "effect/http/HttpRouter";
import * as Effect from "effect/Effect";
import { poppy } from "effect-poppy";

const middleware = Effect.runSync(
  poppy({ organization: { name: "Example", domain: "example.test" } }),
);
const { handler } = HttpRouter.toWebHandler(HttpRouter.middleware(middleware, { global: true }), {
  disableLogger: true,
});

export default { fetch: (request: Request) => handler(request) };
