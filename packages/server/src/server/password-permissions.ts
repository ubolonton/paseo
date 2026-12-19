import type pino from "pino";
import { parseDaemonPermissions, type DaemonPermission } from "./authorization/index.js";
import type { SessionAdmission } from "./websocket-server.js";

// The authMethods of a session that the daemon password admitted: in the hello, or as a bearer.
const PASSWORD_AUTH_METHODS: ReadonlySet<SessionAdmission["authMethod"]> = new Set([
  "password",
  "header_bearer",
]);

/**
 * Reads PASEO_UBLT_PASSWORD_PERMISSIONS (comma-separated) once at daemon start. Upstream, the
 * password gives every permission. Returns null when the variable is unset, which keeps that.
 * Throws on an unknown permission, so that a typo stops the daemon. The local credential (the local
 * CLI) is not a password, and keeps every permission.
 */
export function loadPasswordPermissions(
  logger: pino.Logger,
  env: NodeJS.ProcessEnv = process.env,
): readonly DaemonPermission[] | null {
  const raw = env.PASEO_UBLT_PASSWORD_PERMISSIONS?.trim();
  if (!raw) return null;
  const permissions = parseDaemonPermissions(
    raw
      .split(",")
      .map((p) => p.trim())
      .filter((p) => p.length > 0),
  );
  logger.info({ permissions }, "Daemon password permissions limited");
  return permissions;
}

/** Limits a password admission to `permissions`. Other admissions are returned unchanged. */
export function restrictPasswordAdmission(
  admission: SessionAdmission | null,
  permissions: readonly DaemonPermission[] | null,
): SessionAdmission | null {
  if (!permissions || !admission || !PASSWORD_AUTH_METHODS.has(admission.authMethod)) {
    return admission;
  }
  return {
    ...admission,
    permissions: admission.permissions.filter((p) => permissions.includes(p)),
  };
}
