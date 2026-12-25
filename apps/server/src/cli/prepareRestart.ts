import { AuthEnvironmentMaintainScope } from "@t3tools/contracts/auth";
import * as Console from "effect/Console";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as References from "effect/References";
import * as Runtime from "effect/Runtime";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as Command from "effect/cli/Command";
import * as Flag from "effect/cli/Flag";
import * as GlobalFlag from "effect/cli/GlobalFlag";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerConfig from "../config.ts";
import {
  PREPARE_RESTART_ROUTE,
  PrepareRestartInput,
  PrepareRestartStatus,
} from "../prepareRestart.ts";
import { readLiveServerRuntimeState } from "../serverRuntimeState.ts";
import { baseDirFlag, DurationFromString, resolveCliAuthConfig } from "./config.ts";

class PrepareRestartError extends Schema.TaggedError<PrepareRestartError>()("PrepareRestartError", {
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {
  override readonly [Runtime.errorReported] = false;
}

const decodeStatus = Schema.decodeEffect(Schema.fromJsonString(PrepareRestartStatus));

const describe = ({ state, running, atRisk }: PrepareRestartStatus) =>
  [
    state === "waiting"
      ? "Waiting. New Claude tool calls are held."
      : state === "ready"
        ? "Ready to stop."
        : "Gave up. Held tool calls start again.",
    ...running.map((entry) => `  running: ${entry}`),
    ...atRisk.map((entry) => `  ${state === "ready" ? "will be lost" : "would be lost"}: ${entry}`),
  ].join("\n");

export const prepareRestartCommand = Command.make("prepare-restart", {
  baseDir: baseDirFlag,
  wait: Flag.String("wait").pipe(
    Flag.withSchema(DurationFromString),
    Flag.withDescription(
      "How long to wait for what a restart would lose: threads that need your answer, queued messages, background commands and subagents. Defaults to 5m. Running commands are always waited for.",
    ),
    Flag.withDefault(Duration.minutes(5)),
  ),
  readyAnyway: Flag.Boolean("ready-anyway").pipe(
    Flag.withDescription("After --wait, report ready and lose them, instead of giving up."),
    Flag.withDefault(false),
  ),
  holdFor: Flag.String("hold-for").pipe(
    Flag.withSchema(DurationFromString),
    Flag.withDescription(
      "How long tool calls stay held after this command reports ready, for you to stop the server. Defaults to 2m, up to 30m.",
    ),
    Flag.withDefault(Duration.minutes(2)),
  ),
}).pipe(
  Command.withDescription(
    "Hold new Claude tool calls on the running server, wait for the running ones, and exit 0 once stopping it cuts no command off. Stop this command to call the restart off.",
  ),
  Command.withHandler(({ baseDir, wait, readyAnyway, holdFor }) =>
    Effect.gen(function* () {
      const config = yield* resolveCliAuthConfig(
        { baseDir, devUrl: Option.none() },
        yield* GlobalFlag.LogLevel,
        { quietLogs: true, prepareDirectories: false },
      );
      // Checked before the auth layer starts: that layer creates state, and no server means no state to use.
      const running = yield* readLiveServerRuntimeState(config.serverRuntimeStatePath).pipe(
        Effect.provideService(References.MinimumLogLevel, "Error"),
      );
      if (Option.isNone(running)) {
        return yield* new PrepareRestartError({
          message: `No running T3 Code server uses ${config.baseDir}, so nothing needs to wait.`,
        });
      }
      const last = yield* Effect.gen(function* () {
        const auth = yield* EnvironmentAuth.EnvironmentAuth;
        const session = yield* Effect.acquireRelease(
          auth.issueSession({
            scopes: [AuthEnvironmentMaintainScope],
            subject: "cli",
            label: "t3 cli",
            ttl: Duration.minutes(2),
          }),
          ({ sessionId }) => auth.revokeSession(sessionId).pipe(Effect.ignore({ log: true })),
        );
        const request = yield* HttpClientRequest.post(
          new URL(PREPARE_RESTART_ROUTE, running.value.origin),
        ).pipe(
          HttpClientRequest.bearerToken(session.token),
          HttpClientRequest.schemaBodyJson(PrepareRestartInput)({
            waitMs: Duration.toMillis(wait),
            readyAnyway,
            holdMs: Duration.toMillis(holdFor),
          }),
        );
        const response = yield* HttpClient.execute(request).pipe(
          Effect.flatMap(HttpClientResponse.filterStatusOk),
        );
        return yield* response.stream.pipe(
          Stream.decodeText(),
          Stream.splitLines,
          Stream.filter((line) => line.startsWith("data: ")),
          Stream.mapEffect((line) => decodeStatus(line.slice("data: ".length))),
          Stream.tap((status) => Console.log(describe(status))),
          Stream.runLast,
        );
      }).pipe(
        Effect.scoped,
        Effect.mapError(
          (cause) =>
            new PrepareRestartError({
              cause,
              message:
                "Could not prepare the running T3 Code server for a restart. Check that it is running and up to date.",
            }),
        ),
        Effect.provideService(References.MinimumLogLevel, "Error"),
        Effect.provide(
          EnvironmentAuth.layerRuntime.pipe(
            Layer.provide(ServerConfig.layer(config)),
            Layer.provide(Layer.succeed(References.MinimumLogLevel, "Error")),
          ),
        ),
      );
      const state = Option.getOrUndefined(last)?.state;
      if (state === "ready") return;
      return yield* new PrepareRestartError({
        message:
          state === "gave-up"
            ? "The server is not ready to stop. Try again later, or pass --ready-anyway to lose what is listed above."
            : "The server stopped answering before it was ready.",
      });
    }),
  ),
);
