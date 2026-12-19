import type pino from "pino";
import {
  intersectPermissions,
  parseDaemonPermissions,
  type DaemonPermission,
} from "./authorization/index.js";
import { intersectOptionalCeilings } from "./plugins/access-policy.js";
import type { SessionAdmission } from "./websocket-server.js";

// The authMethods of a session that the daemon password admitted: in the hello, or as a bearer.
const PASSWORD_AUTH_METHODS: ReadonlySet<SessionAdmission["authMethod"]> = new Set([
  "password",
  "header_bearer",
]);

const OWNER_ACCOUNT_ID = "owner";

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

// A remote device key of the Owner account comes from the password: a password sign-in from an app
// without keeps_host_password saves one (`AccessService.admitWithPassword`), and only a caller with
// access.manage can enroll one otherwise. It gets the password's limit, else it skips the limit.
function isPasswordDerived(admission: SessionAdmission): boolean {
  if (PASSWORD_AUTH_METHODS.has(admission.authMethod)) return true;
  return admission.authMethod === "device_key" && admission.accountId === OWNER_ACCOUNT_ID;
}

/**
 * Limits a password admission, or an Owner device-key admission, to `permissions`. Other
 * admissions are returned unchanged.
 *
 * The limit also goes in the permission ceiling. The account of such a session is Owner, and the
 * daemon re-derives permissions as account permissions ∩ ceiling in many places: plugin RPC callers,
 * caller-scoped plugin sockets, the `access.admit.before` refresh, account updates, resumes, and
 * push logins. Without the ceiling, each of these gives every permission.
 */
export function restrictPasswordAdmission(
  admission: SessionAdmission | null,
  permissions: readonly DaemonPermission[] | null,
): SessionAdmission | null {
  if (!permissions || !admission || !isPasswordDerived(admission)) {
    return admission;
  }
  return {
    ...admission,
    permissions: intersectPermissions(admission.permissions, permissions),
    permissionCeiling: intersectOptionalCeilings(admission.permissionCeiling, permissions),
  };
}
