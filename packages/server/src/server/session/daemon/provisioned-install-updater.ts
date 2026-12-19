import type { DaemonSelfUpdater } from "./daemon-self-updater.js";

export const PROVISIONED_INSTALL_UPDATE_ERROR =
  "This daemon's install is managed by the host's provisioning. Self-update is disabled.";

/**
 * Replaces the npm self-updater. The host's provisioning installs a fork release. An npm update
 * would replace it with the upstream `@getpaseo/cli` from the npm registry.
 */
export const provisionedInstallUpdater: Pick<DaemonSelfUpdater, "update"> = {
  async update() {
    return { success: false, error: PROVISIONED_INSTALL_UPDATE_ERROR, newVersion: null };
  },
};
