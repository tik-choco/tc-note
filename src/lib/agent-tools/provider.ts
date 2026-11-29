import { createProvider, fromSharedNodeScope, toolResult, type Provider, type ProviderStatus, type ToolDefinition } from "@tik-choco/mistlib-mcp";
import { createSharedMistNode, currentNodeId } from "../mistNode";
import { confirmToolCall } from "./confirmToolCall";
import { noteTools } from "./tools";

export const AGENT_TOOLS_NAMESPACE = "tc-note";

let provider: Provider | null = null;

/** Creates the page's provider once. It connects only after the user has paired this site. */
export function startAgentTools(): Provider | null {
  if (provider) return provider;
  let instance: Provider | undefined;
  try {
    instance = createProvider({
      namespace: AGENT_TOOLS_NAMESPACE,
      title: "TC Note",
      transport: fromSharedNodeScope(id => createSharedMistNode(id), currentNodeId()),
      confirm: request => confirmToolCall({
        tool: request.name,
        title: request.definition.title ?? request.name,
        arguments: request.arguments,
      }, request.signal),
    });
    for (const tool of noteTools) {
      instance.registerTool(tool.name, tool.definition as unknown as ToolDefinition, async (args, ctx) => toolResult(await tool.handler(args, ctx)));
    }
    provider = instance;
  } catch (error) {
    void instance?.dispose().catch(disposeError => console.warn("[agent-tools] provider cleanup failed", disposeError));
    console.warn("[agent-tools] provider unavailable", error);
    provider = null;
  }
  return provider;
}

export function agentToolsStatus(): ProviderStatus {
  return provider?.status ?? { state: "error" };
}
