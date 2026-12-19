import { afterEach, describe, expect, test } from "vitest";
import { hashSync } from "bcryptjs";
import { createTestPaseoDaemon } from "./test-utils/paseo-daemon.js";
import { rawHello } from "./test-utils/raw-hello.js";
import { loadPasswordPermissions } from "./password-permissions.js";
import { createTestLogger } from "../test-utils/test-logger.js";

const PASSWORD = "correct-password";

describe("PASEO_UBLT_PASSWORD_PERMISSIONS", () => {
  afterEach(() => {
    delete process.env.PASEO_UBLT_PASSWORD_PERMISSIONS;
  });

  test("limits a password session to the listed permissions", async () => {
    process.env.PASEO_UBLT_PASSWORD_PERMISSIONS = "daemon.read, workspace.read";
    const daemon = await createTestPaseoDaemon({ auth: { password: hashSync(PASSWORD, 4) } });
    try {
      const result = await rawHello({ port: daemon.port, password: PASSWORD });
      expect(result).toMatchObject({ kind: "server_info" });
      const permissions = result.kind === "server_info" ? result.payload.permissions : undefined;
      expect(new Set(permissions as string[])).toEqual(new Set(["daemon.read", "workspace.read"]));
    } finally {
      await daemon.close();
    }
  });

  test("keeps every permission when unset", () => {
    expect(loadPasswordPermissions(createTestLogger(), {})).toBeNull();
  });

  test("rejects an unknown permission", () => {
    expect(() =>
      loadPasswordPermissions(createTestLogger(), {
        PASEO_UBLT_PASSWORD_PERMISSIONS: "daemon.reed",
      }),
    ).toThrow();
  });
});
