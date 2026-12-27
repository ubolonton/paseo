import type { Logger } from "pino";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { HostSummary } from "@getpaseo/protocol/hosts";

/**
 * Logs a connected host's change to status "error". Call it at each transition, so that the
 * log shows when a fleet route stopped working and why the destination refused it.
 */
export function logConnectedHostError(
  logger: Logger | undefined,
  row: Pick<HostSummary, "registrationId" | "error" | "nextRetryAt">,
  rejection: DaemonClient["helloRejection"],
): void {
  logger?.warn(
    {
      registrationId: row.registrationId,
      code: row.error?.code,
      rejectionReason: rejection?.reason ?? null,
      rejectionMessage: rejection?.message ?? null,
      nextRetryAt: row.nextRetryAt,
    },
    "Connected host status changed to error",
  );
}
