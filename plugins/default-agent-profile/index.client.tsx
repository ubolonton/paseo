import type { PluginClientContext } from "@getpaseo/plugin/client";
import { DefaultAgentProfile } from "./client/item.js";

export default function contribute(client: PluginClientContext) {
  return client.addComposerItem({ id: "default-agent-profile", Component: DefaultAgentProfile });
}
