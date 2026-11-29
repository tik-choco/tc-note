import { agentToolMessages } from "./messages";
import "../../styles/agent-tools.css";

export type ToolCallRequest = { tool: string; title: string; arguments: unknown };

function showConfirmation(req: ToolCallRequest, signal: AbortSignal): Promise<boolean> {
  return new Promise(resolve => {
    const copy = agentToolMessages(document.documentElement.lang);
    const dialog = document.createElement("dialog");
    dialog.className = "agent-tool-confirm";
    dialog.setAttribute("aria-labelledby", "agent-tool-confirm-title");
    dialog.setAttribute("aria-describedby", "agent-tool-confirm-summary");
    const heading = document.createElement("h2");
    heading.id = "agent-tool-confirm-title";
    heading.textContent = copy.confirm;
    const title = document.createElement("p");
    title.textContent = req.title;
    const tool = document.createElement("p");
    tool.textContent = copy.tool + ": " + req.tool;
    const summary = document.createElement("p");
    summary.id = "agent-tool-confirm-summary";
    const compact = JSON.stringify(req.arguments);
    summary.textContent = compact.length > 400 ? `${compact.slice(0, 400)}…` : compact;
    const details = document.createElement("details");
    const toggle = document.createElement("summary");
    toggle.textContent = copy.showFull;
    const full = document.createElement("pre");
    full.className = "agent-tool-full-arguments";
    full.tabIndex = 0;
    full.textContent = JSON.stringify(req.arguments, null, 2);
    details.append(toggle, full);
    const actions = document.createElement("div");
    actions.className = "app-settings-actions";
    const deny = document.createElement("button");
    deny.type = "button";
    deny.textContent = copy.deny;
    deny.autofocus = true;
    const allow = document.createElement("button");
    allow.type = "button";
    allow.textContent = copy.allow;
    actions.append(deny, allow);
    dialog.append(heading, title, tool, summary, details, actions);

    const invoker = document.activeElement;
    let settled = false;
    function finish(approved: boolean) {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", abort);
      if (dialog.open) dialog.close();
      dialog.remove();
      if (invoker instanceof HTMLElement && invoker.isConnected) invoker.focus();
      resolve(approved && !signal.aborted);
    }
    const abort = () => finish(false);
    deny.addEventListener("click", () => finish(false));
    allow.addEventListener("click", () => finish(true));
    dialog.addEventListener("cancel", event => {
      event.preventDefault();
      finish(false);
    });
    dialog.addEventListener("close", () => finish(false));
    // The native dialog owns keyboard interaction while it is open.
    dialog.addEventListener("keydown", event => {
      event.stopPropagation();
      if (event.key === "Escape" && !event.isComposing) {
        event.preventDefault();
        finish(false);
      }
    });
    try {
      if (signal.aborted) { finish(false); return; }
      signal.addEventListener("abort", abort, { once: true });
      document.body.append(dialog);
      dialog.showModal();
      deny.focus();
    } catch {
      finish(false);
    }
  });
}

// Reject overlapping confirmations rather than queueing requests that may expire.
let confirming = false;

export async function confirmToolCall(req: ToolCallRequest, signal: AbortSignal): Promise<boolean> {
  if (confirming || signal.aborted) return false;
  confirming = true;
  try {
    return await showConfirmation(req, signal);
  } catch {
    return false;
  } finally {
    confirming = false;
  }
}
