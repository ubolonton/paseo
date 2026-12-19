import { describe, expect, test } from "vitest";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import type { SessionOutboundMessage } from "../../messages.js";
import { DaemonSelfUpdateSessionController } from "./daemon-self-update-session-controller.js";
import {
  PROVISIONED_INSTALL_UPDATE_ERROR,
  provisionedInstallUpdater,
} from "./provisioned-install-updater.js";

describe("provisionedInstallUpdater", () => {
  test("refuses an update request without a restart", async () => {
    const emitted: SessionOutboundMessage[] = [];
    const restartIntents: unknown[] = [];
    const controller = new DaemonSelfUpdateSessionController({
      clientId: "client-1",
      daemonVersion: "0.22.0",
      emit: (msg) => emitted.push(msg),
      emitLifecycleIntent: (intent) => restartIntents.push(intent),
      sessionLogger: createTestLogger(),
      updater: provisionedInstallUpdater,
    });

    await controller.dispatch({ type: "daemon.update.request", requestId: "update-1" });

    expect(emitted).toEqual([
      {
        type: "daemon.update.response",
        payload: {
          requestId: "update-1",
          success: false,
          error: PROVISIONED_INSTALL_UPDATE_ERROR,
          previousVersion: "0.22.0",
          newVersion: null,
        },
      },
    ]);
    expect(restartIntents).toEqual([]);
  });
});
