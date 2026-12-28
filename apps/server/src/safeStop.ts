import { AuthEnvironmentMaintainScope } from "@t3tools/contracts/auth";
import type { ServerSafeStop } from "@t3tools/contracts/server";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as FiberHandle from "effect/FiberHandle";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpServerResponse from "effect/http/HttpServerResponse";

import * as EnvironmentAuth from "./auth/EnvironmentAuth.ts";
import { ClaudeToolHold, TOOL_HOLD_LIMIT } from "./orchestration-v2/Adapters/claudeToolHold.ts";
import * as PrepareRestart from "./prepareRestart.ts";

/** Stops every agent between two commands, so that the computer can be turned off. */
export class SafeStop extends Context.Service<
  SafeStop,
  {
    /** Does nothing while the agents are already being stopped. */
    readonly start: Effect.Effect<void>;
    /** Lets the agents go on. */
    readonly cancel: Effect.Effect<void>;
    readonly changes: Stream.Stream<ServerSafeStop | null>;
  }
>()("t3/safeStop") {}

const make = Effect.fn("safeStop.make")(function* () {
  const { settle } = yield* PrepareRestart.make();
  const toolHold = yield* ClaudeToolHold;
  const serverScope = yield* Effect.scope;
  const current = yield* SubscriptionRef.make<ServerSafeStop | null>(null);
  const stopping = yield* FiberHandle.make();
  const requests = yield* Semaphore.make(1);
  let hold: Scope.Closeable | undefined;

  const release = Effect.suspend(() => {
    const held = hold;
    hold = undefined;
    return held === undefined ? Effect.void : Scope.close(held, Exit.void);
  }).pipe(Effect.andThen(SubscriptionRef.set(current, null)));

  const start = Effect.gen(function* () {
    if (hold !== undefined) return;
    const held = yield* Scope.make();
    hold = held;
    yield* SubscriptionRef.set(current, { ready: false, threads: 0, backgroundTasks: 0 });
    yield* FiberHandle.run(
      stopping,
      // Only running commands are waited for. A question or a dev server could last for hours.
      settle({ waitMs: 0, readyAnyway: true }, toolHold.holdForShutdown, held).pipe(
        Stream.runForEach(({ state, threads, backgroundTasks }) =>
          SubscriptionRef.set(current, { ready: state === "ready", threads, backgroundTasks }),
        ),
        Effect.andThen(Effect.never),
        // Claude Code would report the held calls as refused.
        Effect.timeoutOption(TOOL_HOLD_LIMIT),
        Effect.catchCause((cause) =>
          Effect.logWarning("Could not stop the agents safely", { cause }),
        ),
        Effect.andThen(release),
      ),
    );
  });

  // A client that goes away must not leave the agents half held.
  const outliveClient = (effect: Effect.Effect<void>) =>
    effect.pipe(requests.withPermits(1), Effect.forkIn(serverScope), Effect.flatMap(Fiber.join));

  return SafeStop.of({
    start: outliveClient(start).pipe(Effect.withSpan("SafeStop.start")),
    cancel: outliveClient(FiberHandle.clear(stopping).pipe(Effect.andThen(release))).pipe(
      Effect.withSpan("SafeStop.cancel"),
    ),
    changes: SubscriptionRef.changes(current).pipe(Stream.changes),
  });
});

export const layer = Layer.effect(SafeStop, make());

const SAFE_STOP_ROUTE = "/api/safe-stop";

/** The desktop app calls this when the system shuts down. It answers once the computer may go. */
export const layerRoute = Layer.unwrap(
  Effect.map(SafeStop, ({ start, changes }) =>
    HttpRouter.add(
      "POST",
      SAFE_STOP_ROUTE,
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const auth = yield* EnvironmentAuth.EnvironmentAuth;
        const session = yield* auth.authenticateHttpRequest(request).pipe(Effect.option);
        if (Option.isNone(session)) return HttpServerResponse.empty({ status: 401 });
        if (!session.value.scopes.includes(AuthEnvironmentMaintainScope)) {
          return HttpServerResponse.empty({ status: 403 });
        }
        yield* start;
        yield* changes.pipe(
          Stream.filter((status) => status === null || status.ready),
          Stream.runHead,
        );
        return HttpServerResponse.empty({ status: 204 });
      }),
    ),
  ),
);
