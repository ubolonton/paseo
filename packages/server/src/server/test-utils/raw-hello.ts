import { WebSocket } from "ws";

export type RawHelloResult =
  | { kind: "server_info"; payload: Record<string, unknown> }
  | { kind: "closed"; code: number; reason: string };

/**
 * Opens a WebSocket to a test daemon, sends a hello, and returns the server_info payload or the
 * close. For admission tests that need request headers, which DaemonClient does not set.
 */
export async function rawHello(params: {
  port: number;
  host?: string;
  headers?: Record<string, string>;
  password?: string;
}): Promise<RawHelloResult> {
  const ws = new WebSocket(`ws://${params.host ?? "127.0.0.1"}:${params.port}/ws`, {
    headers: params.headers,
  });
  await new Promise<void>((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("error", reject);
  });
  try {
    return await new Promise<RawHelloResult>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("Timed out waiting for hello result")),
        5_000,
      );
      ws.on("message", (data) => {
        const frame = JSON.parse(data.toString()) as {
          type?: string;
          message?: { payload?: Record<string, unknown> };
        };
        if (frame.type === "session" && frame.message?.payload?.status === "server_info") {
          clearTimeout(timer);
          resolve({ kind: "server_info", payload: frame.message.payload });
        }
      });
      ws.once("close", (code, reason) => {
        clearTimeout(timer);
        resolve({ kind: "closed", code, reason: reason.toString() });
      });
      ws.send(
        JSON.stringify({
          type: "hello",
          clientId: "raw-hello-test",
          clientType: "cli",
          protocolVersion: 2,
          ...(params.password ? { auth: { kind: "password", password: params.password } } : {}),
        }),
      );
    });
  } finally {
    ws.close();
  }
}
