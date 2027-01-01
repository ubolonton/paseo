import fs from "node:fs";
import type pino from "pino";
import type { JsonValue } from "@getpaseo/protocol/agent-types";
import {
  intersectPermissions,
  OWNER_PERMISSIONS,
  parseDaemonPermissions,
  type DaemonPermission,
} from "./authorization/index.js";
import type { AccessCallerContext, AccessHelloAnswer, AccessService } from "./access/index.js";
import { describeTailnetIdentity, TailnetProxy, type TailnetIdentity } from "./tailnet-proxy.js";
import type { SessionAdmission } from "./websocket-server.js";

// One account per principal (ADR 0025 of the home lab). The principals file lists the principals
// with their permissions, and the tailnet bindings. At start, the daemon upserts one account per
// principal, with the external key (ublt, <principal id>), and revokes the accounts of principals
// that the file no longer lists. A binding is a way in to an account: after upstream's admission
// finds no sign-in, a login or a tag from a trusted proxy (TailnetProxy) maps to one account.

const EXTERNAL_PROVIDER = "ublt";
// Marks the accounts that this file owns, so that a later start finds those to revoke. Upstream's
// account list does not show the external key.
const PRINCIPAL_METADATA_KEY = "ublt.principal";
// Shows plugins and audit hooks which binding admitted a session (`PluginCallOrigin`).
const BINDING_SESSION_METADATA_KEY = "ublt.tailnetBinding";
const PRINCIPAL_ID = /^(user|tag|host):\S+$/;
const FILE_KEYS = new Set(["principals", "bindings"]);
const BINDING_KEYS = new Set(["login", "tag", "principal", "ceiling"]);
// The system acts for the file. No account id: audit hooks show the system account as the actor.
const FILE_CALLER: AccessCallerContext = { permissions: OWNER_PERMISSIONS, transport: "local_ipc" };

type HelloAnswer = AccessHelloAnswer<SessionAdmission>;

export interface TailnetBinding {
  kind: "login" | "tag";
  value: string;
  principal: string;
  ceiling?: readonly DaemonPermission[];
}

export interface PrincipalsFile {
  principals: ReadonlyMap<string, readonly DaemonPermission[]>;
  bindings: readonly TailnetBinding[];
}

type BindingMatch = { binding: TailnetBinding } | { refusal: string };

export class TailnetAccounts {
  private readonly loginBindings = new Map<string, TailnetBinding>();
  private readonly tagBindings = new Map<string, TailnetBinding>();

  private constructor(
    private readonly access: AccessService,
    private readonly accountIds: ReadonlyMap<string, string>,
    bindings: readonly TailnetBinding[],
    readonly proxy: TailnetProxy | null,
  ) {
    for (const binding of bindings) {
      (binding.kind === "login" ? this.loginBindings : this.tagBindings).set(
        binding.value,
        binding,
      );
    }
  }

  /**
   * Reads PASEO_UBLT_PRINCIPALS_FILE and the proxy variables (`TailnetProxy.fromEnv`) once at
   * daemon start, and provisions the accounts. Returns null without a file. Throws on an invalid
   * file, so that a typo stops the daemon.
   */
  static fromEnv(
    logger: pino.Logger,
    access: AccessService,
    env: NodeJS.ProcessEnv = process.env,
  ): TailnetAccounts | null {
    const proxy = TailnetProxy.fromEnv(logger, env);
    const file = env.PASEO_UBLT_PRINCIPALS_FILE?.trim();
    if (!file) {
      if (proxy) {
        logger.error("Tailnet proxy headers are set without PASEO_UBLT_PRINCIPALS_FILE");
      }
      return null;
    }
    // Read once, while the daemon starts and before it accepts connections. Async would need the
    // constructor of the WebSocket server to change, an upstream touch point.
    // oxlint-disable-next-line paseo/no-sync-io
    const parsed = parsePrincipalsFile(file, fs.readFileSync(file, "utf8"));
    const accountIds = provisionAccounts(access, parsed.principals, logger);
    logger.info(
      {
        principals: [...parsed.principals.keys()],
        bindings: parsed.bindings.map(describeBinding),
        bindingsEnabled: proxy !== null,
      },
      "Tailnet accounts provisioned",
    );
    return new TailnetAccounts(access, accountIds, parsed.bindings, proxy);
  }

  /**
   * Runs after upstream's admission (`AccessService.resolveHello`) for a connection from a trusted
   * proxy. Upstream's invite, sign-in plugins, saved sign-in and password answers stay final. Its
   * "nobody matched" refusal, and its open-mode Owner admission, become the binding's answer: a
   * proxied connection gets the account of its binding or nothing.
   */
  async answerHello(
    upstream: HelloAnswer | Promise<HelloAnswer>,
    identity: TailnetIdentity,
    logger: pino.Logger,
  ): Promise<HelloAnswer> {
    const answer = await upstream;
    if (!fallsThroughToBinding(answer)) return answer;
    const match = this.match(identity);
    if ("refusal" in match) {
      logger.warn(
        { tailnetIdentity: describeTailnetIdentity(identity), refusal: match.refusal },
        "Refused tailnet identity",
      );
      return refusal(answer, match.refusal);
    }
    return this.admit(match.binding, logger);
  }

  /**
   * A login maps by its binding. Tags map when exactly one of them has a binding. Both at once
   * means the proxy passed a client's copy of a header through, so nothing maps.
   */
  match(identity: TailnetIdentity): BindingMatch {
    if (identity.login !== undefined && identity.tags !== undefined) {
      return { refusal: "The proxy sent both a login and tags" };
    }
    if (identity.login !== undefined) {
      const binding = this.loginBindings.get(identity.login);
      return binding
        ? { binding }
        : { refusal: `Tailnet login ${identity.login} has no binding on this daemon` };
    }
    const tags = identity.tags ?? [];
    const bound = [...new Set(tags)].flatMap((tag) => this.tagBindings.get(tag) ?? []);
    if (bound.length === 1) return { binding: bound[0]! };
    return {
      refusal:
        bound.length === 0
          ? `Tailnet tags ${tags.join(",")} have no binding on this daemon`
          : `Tailnet tags ${bound.map((b) => b.value).join(",")} match more than one binding`,
    };
  }

  // No provenDevice in the admission, although the device may have proved a key: upstream enrolls
  // the proven key of a live session into its account when the session turns on access control or
  // removes the password (`AccessService.callerDeviceEnrollment`). Only an invite pairs a key.
  private admit(binding: TailnetBinding, logger: pino.Logger): HelloAnswer {
    const accountId = this.accountIds.get(binding.principal);
    const account = accountId ? this.access.resolveAccount(accountId) : null;
    if (!account || account.revokedAt !== null) {
      logger.warn(
        { binding: describeBinding(binding) },
        "Refused tailnet binding to a revoked account",
      );
      return {
        kind: "rejected",
        reason: "account_revoked",
        message: "Account is revoked",
        authMethod: "plugin",
      };
    }
    const permissions = intersectPermissions(account.permissions, binding.ceiling);
    logger.info(
      { binding: describeBinding(binding), accountId: account.id, permissions },
      "Admitted tailnet binding",
    );
    const bindingRecord: Record<string, JsonValue> = {
      kind: binding.kind,
      value: binding.value,
      principal: binding.principal,
    };
    return {
      kind: "admitted",
      admission: {
        principalId: account.id,
        accountId: account.id,
        accountLabel: account.label,
        credentialId: null,
        permissions,
        // The ceiling stays with the session: the daemon re-derives its permissions from the live
        // account ∩ ceiling (account updates, admission hooks, plugin callers, push logins).
        ...(binding.ceiling ? { permissionCeiling: [...binding.ceiling] } : {}),
        // "plugin" is upstream's method for a login that an outside authenticator vouches for. It
        // does not rest on the daemon password, so a password change keeps it.
        authMethod: "plugin",
        sessionMetadata: { [BINDING_SESSION_METADATA_KEY]: bindingRecord },
      },
    };
  }
}

// Upstream's own "nobody matched" refusals carry these reasons with its own auth methods. A sign-in
// plugin's or an invite's refusal carries "plugin" or "invite", and stays final.
function fallsThroughToBinding(answer: HelloAnswer): boolean {
  if (answer.kind === "admitted") return answer.admission.authMethod === "unprotected";
  if (answer.kind !== "rejected") return false;
  if (answer.authMethod === "plugin" || answer.authMethod === "invite") return false;
  return answer.reason === "auth_required" || answer.reason === "password_required";
}

function refusal(upstream: HelloAnswer, message: string): HelloAnswer {
  if (upstream.kind === "rejected") return { ...upstream, message };
  return { kind: "rejected", reason: "auth_required", message, authMethod: "unprotected" };
}

function describeBinding(binding: TailnetBinding): string {
  return `${binding.kind}:${binding.value} -> ${binding.principal}`;
}

/**
 * Upserts one account per principal and revokes the accounts of the principals that the file no
 * longer lists. Revoking also revokes their device keys and invites. A principal that comes back
 * gets its account back (`allowReactivate`), without those keys. Returns principal id → account id.
 */
export function provisionAccounts(
  access: AccessService,
  principals: ReadonlyMap<string, readonly DaemonPermission[]>,
  logger: pino.Logger,
): ReadonlyMap<string, string> {
  const accountIds = new Map<string, string>();
  for (const [principal, permissions] of principals) {
    const { account } = access.upsertExternalAccount(FILE_CALLER, {
      provider: EXTERNAL_PROVIDER,
      subject: principal,
      label: principal,
      permissions,
      service: !principal.startsWith("user:"),
      metadata: { [PRINCIPAL_METADATA_KEY]: principal },
      allowReactivate: true,
    });
    accountIds.set(principal, account.id);
  }
  for (const account of access.listAccounts(FILE_CALLER).accounts) {
    const principal = account.metadata?.[PRINCIPAL_METADATA_KEY];
    if (typeof principal !== "string" || accountIds.get(principal) === account.id) continue;
    logger.info(
      { principal, accountId: account.id },
      "Revoking the account of a removed principal",
    );
    // The store write and the session evictions happen before the first await.
    access.revokeAccount(FILE_CALLER, account.id).catch((err: unknown) => {
      logger.error(
        { err, principal, accountId: account.id },
        "Failed to revoke a principal account",
      );
    });
  }
  return accountIds;
}

export function parsePrincipalsFile(file: string, text: string): PrincipalsFile {
  const fail = (message: string): never => {
    throw new Error(`${file}: ${message}`);
  };
  const raw: unknown = JSON.parse(text);
  if (!isPlainObject(raw)) fail('expected an object with "principals" and "bindings"');
  const root = raw as Record<string, unknown>;
  const unknownKey = Object.keys(root).find((key) => !FILE_KEYS.has(key));
  if (unknownKey !== undefined) fail(`unknown key "${unknownKey}"`);
  if (!isPlainObject(root.principals)) fail('"principals" must map principal id to permissions');

  const principals = new Map<string, readonly DaemonPermission[]>();
  for (const [id, permissions] of Object.entries(root.principals as Record<string, unknown>)) {
    if (!PRINCIPAL_ID.test(id))
      fail(`principal "${id}" must be user:<name>, tag:<tag> or host:<name>`);
    principals.set(id, parsePermissionList(permissions, `the permissions of "${id}"`, fail));
  }

  const rawBindings = root.bindings ?? [];
  if (!Array.isArray(rawBindings)) fail('"bindings" must be an array');
  const bindings: TailnetBinding[] = [];
  const seen = new Set<string>();
  for (const [index, entry] of (rawBindings as unknown[]).entries()) {
    const where = `binding ${index}`;
    if (!isPlainObject(entry)) fail(`${where} must be an object`);
    const fields = entry as Record<string, unknown>;
    const unknownField = Object.keys(fields).find((key) => !BINDING_KEYS.has(key));
    if (unknownField !== undefined) fail(`${where} has unknown key "${unknownField}"`);
    const kinds = (["login", "tag"] as const).filter((kind) => fields[kind] !== undefined);
    if (kinds.length !== 1) fail(`${where} must have exactly one of "login" or "tag"`);
    const kind = kinds[0]!;
    const value = fields[kind];
    if (typeof value !== "string" || value.length === 0)
      fail(`${where}: "${kind}" must be a string`);
    if (kind === "tag" && !(value as string).startsWith("tag:")) {
      fail(`${where}: "tag" must start with "tag:"`);
    }
    const principal = fields.principal;
    if (typeof principal !== "string" || !principals.has(principal)) {
      fail(`${where}: "principal" must name an entry of "principals"`);
    }
    const key = `${kind}:${value as string}`;
    if (seen.has(key)) fail(`${where}: ${key} has more than one binding`);
    seen.add(key);
    bindings.push({
      kind,
      value: value as string,
      principal: principal as string,
      ...(fields.ceiling !== undefined
        ? { ceiling: parsePermissionList(fields.ceiling, `${where}: "ceiling"`, fail) }
        : {}),
    });
  }
  return { principals, bindings };
}

function parsePermissionList(
  value: unknown,
  what: string,
  fail: (message: string) => never,
): readonly DaemonPermission[] {
  if (!Array.isArray(value) || value.length === 0 || !value.every((p) => typeof p === "string")) {
    fail(`${what} must be a non-empty array of strings`);
  }
  try {
    return parseDaemonPermissions(value as string[]);
  } catch (error) {
    return fail(`${what}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function isPlainObject(value: unknown): boolean {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
