import { useEffect, useState } from "preact/hooks";
import type { ProviderStatus } from "@tik-choco/mistlib-mcp";
import { startAgentTools } from "../lib/agent-tools/provider";
import { useAppSettings } from "../hooks/useAppSettings";
import { agentToolMessages } from "../lib/agent-tools/messages";
import { noteTools } from "../lib/agent-tools/tools";
import "../styles/agent-tools.css";

export type AgentToolsSettingsProps = {
  status: "unpaired" | "connecting" | "connected" | "error";
  fingerprint?: string;
  error?: string;
  tools: Array<{ name: string; title: string; readOnly: boolean }>;
  onPair(code: string): Promise<void>;
  onUnpair(): Promise<void>;
};

export function AgentToolsSettings(props: AgentToolsSettingsProps) {
  const { language } = useAppSettings();
  const copy = agentToolMessages(language);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState("");
  const connected = props.status === "connected";
  const disabled = busy || props.status === "connecting";
  async function run(operation: () => Promise<void>) {
    if (disabled) return;
    setLocalError("");
    setBusy(true);
    try {
      await operation();
      setCode("");
    } catch (error) {
      setLocalError(error instanceof Error && error.message ? error.message : copy.failed);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section class="app-settings-section agent-tools-settings" aria-label={copy.heading}>
      <span class="app-settings-label">{copy.heading}</span>
      <p class="llm-settings-hint">{copy.shared}</p>
      <p class="llm-settings-hint">{copy.confirmation}</p>
      <p role="status" class="agent-tools-status">{copy[props.status]}</p>
      {props.fingerprint && <p class="agent-tools-fingerprint">{copy.fingerprint}: <code>{props.fingerprint}</code></p>}
      {!connected && (
        <>
          <label class="app-settings-label" for="agent-pairing-code">{copy.code}</label>
          <input id="agent-pairing-code" class="app-settings-select agent-tools-code" type="password" autoComplete="off"
            value={code} disabled={disabled} onInput={event => setCode(event.currentTarget.value)}
            onKeyDown={event => {
              if (event.key === "Enter" && !event.isComposing && code.trim() && !disabled) {
                event.preventDefault();
                void run(() => props.onPair(code.trim()));
              }
            }} />
          <button type="button" disabled={disabled || !code.trim()} onClick={() => void run(() => props.onPair(code.trim()))}>
            {copy.pair}
          </button>
        </>
      )}
      {(connected || props.fingerprint || props.status === "error") && (
        <button type="button" disabled={disabled} onClick={() => void run(props.onUnpair)}>{copy.unpair}</button>
      )}
      {(props.error || localError) && <p role="alert" class="agent-tools-error">{localError || props.error}</p>}
      <span class="app-settings-label">{copy.tools}</span>
      <ul class="agent-tools-list">
        {props.tools.map(tool => (
          <li key={tool.name} class="app-settings-option">
            <span>{tool.name === "list" || tool.name === "get" || tool.name === "create" ? copy[tool.name] : tool.title} <code>{tool.name}</code></span>
            <span class="agent-tools-badge">{tool.readOnly ? copy.read : copy.write}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function AgentToolsSettingsPlaceholder() {
  const { language } = useAppSettings();
  const copy = agentToolMessages(language);
  const provider = startAgentTools();
  const [status, setStatus] = useState<ProviderStatus>(() => provider?.status ?? { state: "error" });
  useEffect(() => provider ? provider.onStatus(setStatus) : undefined, [provider]);
  return <AgentToolsSettings
    status={status.state}
    fingerprint={status.fingerprint}
    error={provider ? undefined : copy.unavailable}
    tools={noteTools.map(tool => ({
      name: tool.name,
      title: tool.definition.title,
      readOnly: tool.definition.annotations.readOnlyHint === true,
    }))}
    onPair={async code => { if (!provider) throw new Error(copy.unavailable); await provider.pair(code); }}
    onUnpair={async () => { if (!provider) throw new Error(copy.unavailable); await provider.unpair(); }}
  />;
}
