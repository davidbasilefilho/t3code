import { PRIMARY_LOCAL_ENVIRONMENT_ID } from "@t3tools/contracts/ipc";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import type * as Electron from "electron";

import * as DesktopBackendPool from "../backend/DesktopBackendPool.ts";
import * as DesktopLocalEnvironmentAuth from "../backend/DesktopLocalEnvironmentAuth.ts";
import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronPowerMonitor from "../electron/ElectronPowerMonitor.ts";
import { makeComponentLogger } from "./DesktopObservability.ts";

const { logInfo, logWarning } = makeComponentLogger("desktop-system-shutdown");

/** Ends once no agent of the local server runs a command, and none starts another. */
const stopAgentsSafely = Effect.gen(function* () {
  const pool = yield* DesktopBackendPool.DesktopBackendPool;
  const localAuth = yield* DesktopLocalEnvironmentAuth.DesktopLocalEnvironmentAuth;
  const httpClient = yield* HttpClient.HttpClient;
  const primary = (yield* pool.list).find(({ id }) => id === PRIMARY_LOCAL_ENVIRONMENT_ID);
  const config = primary === undefined ? Option.none() : yield* primary.currentConfig;
  if (Option.isNone(config)) return;
  // The token waits for a server that is still starting, which has no agent to stop.
  const token = yield* localAuth.getBearerToken.pipe(Effect.timeout("3 seconds"));
  yield* HttpClientRequest.post(new URL("/api/safe-stop", config.value.httpBaseUrl)).pipe(
    HttpClientRequest.bearerToken(token),
    httpClient.execute,
    Effect.flatMap(HttpClientResponse.filterStatusOk),
  );
  yield* logInfo("agents stopped between commands");
}).pipe(
  Effect.catchCause((cause) => logWarning("could not stop the agents safely", { cause })),
  Effect.withSpan("desktop.systemShutdown.stopAgentsSafely"),
);

/** Uses the time the system gives before it ends programs to let running commands finish. */
export const listen = Effect.gen(function* () {
  const electronApp = yield* ElectronApp.ElectronApp;
  const powerMonitor = yield* ElectronPowerMonitor.ElectronPowerMonitor;
  const runFork = Effect.runForkWith(
    yield* Effect.context<Effect.Services<typeof stopAgentsSafely>>(),
  );

  yield* powerMonitor.onShutdown((event) => {
    event.preventDefault();
    runFork(stopAgentsSafely.pipe(Effect.andThen(electronApp.quit)));
  });
  // Windows has no such event for the app. Preventing this one could call the shutdown off.
  yield* electronApp.on(
    "browser-window-created",
    (_event: Electron.Event, window: Electron.BrowserWindow) => {
      window.on("query-session-end", () => {
        runFork(stopAgentsSafely);
      });
    },
  );
});
