import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { IconAlertCircle, IconCheck, IconChevronDown, IconCloud, IconDeviceDesktop, IconPlugConnected } from "@tabler/icons-react";
import { CopyIcon, RefreshIcon } from "@hellotest/platform/frontend/src/platform/components/AppIcons";
import { DialogCloseButton } from "@hellotest/platform/frontend/src/shared/components/DialogCloseButton";
import { useDialogFocus } from "@hellotest/platform/frontend/src/shared/hooks/useDialogFocus";
import { useSplitActionMenu } from "@hellotest/platform/frontend/src/shared/hooks/useSplitActionMenu";
import type { useRepositoryInspectAgent } from "../hooks/useRepositoryInspectAgent";
import "./ObjectRepositoryInspector.css";

export type InspectSessionMode = "local" | "remote";
type AgentConnection = ReturnType<typeof useRepositoryInspectAgent>;
type AgentSetupProps = { connection: AgentConnection; onUseRemote?: () => void };
type AgentSetupPlatform = "shell" | "windows";
const FEEDBACK_DURATION_MS = 2200;

export function RepositoryAgentStatus({ connection }: { connection: AgentConnection }) {
  const connected = connection.state === "connected";
  const label = connected ? "Agent connected" : connection.state === "checking" ? "Checking agent…" : "Connect local agent";
  const title = connected ? connection.agent?.localExecution ? "Local agent ready on this computer" : "Browser paired. Update the agent to run tests locally." : connection.message;
  return (
    <button className={`ghost-button repository-agent-status${connected ? " is-connected" : ""}`} onClick={connection.openSetup} type="button" title={title} aria-haspopup="dialog">
      {connected ? <span className="repository-agent-status-dot" aria-hidden="true" /> : <IconPlugConnected aria-hidden="true" size={16} />}
      <span>{label}</span>
    </button>
  );
}

export function RepositoryAgentSetup(props: AgentSetupProps) {
  const [platform, setPlatform] = useState<AgentSetupPlatform>(() => /Win/i.test(navigator.platform) ? "windows" : "shell");
  return props.connection.setupOpen ? <RepositoryAgentSetupDialog {...props} platform={platform} onPlatformChange={setPlatform} /> : null;
}

function RepositoryAgentSetupDialog({ connection, onUseRemote, platform, onPlatformChange }: AgentSetupProps & { platform: AgentSetupPlatform; onPlatformChange: (value: AgentSetupPlatform) => void }) {
  const [checkFeedback, setCheckFeedback] = useState<{ state: "connected" | "disconnected" } | null>(null);
  const close = () => connection.setSetupOpen(false);
  const dialogRef = useDialogFocus<HTMLDivElement>({ onClose: close });
  const titleId = useId();
  const command = platform === "windows" ? connection.windowsCommand : connection.command;
  const { state } = connection;
  const feedback = checkFeedback?.state === state ? checkFeedback.state : null;
  const statusLabel = state === "connected" ? "Agent connected" : state === "checking" ? "Checking agent…" : state === "disconnected" ? "Agent not connected" : "Connection not checked";

  useEffect(() => {
    if (!checkFeedback) return;
    if (!feedback) {
      setCheckFeedback(null);
      return;
    }
    const timer = setTimeout(() => setCheckFeedback(null), FEEDBACK_DURATION_MS);
    return () => clearTimeout(timer);
  }, [checkFeedback, feedback]);

  async function checkConnection() {
    if (state === "checking") return;
    setCheckFeedback(null);
    const result = await connection.check();
    if (result !== undefined) setCheckFeedback({ state: result ? "connected" : "disconnected" });
  }

  return createPortal(
    <div className="modal-backdrop repository-agent-setup-backdrop" role="presentation">
      <div className="modal-card repository-agent-setup" ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1}>
        <header className="dialog-header">
          <div><h2 id={titleId}>Connect local agent</h2><p>Inspect and record private apps and run tests on this computer.</p></div>
          <DialogCloseButton label="Close local agent setup" onClick={close} />
        </header>
        <div className="repository-agent-setup-body">
          <div className={`repository-agent-connection${state === "connected" ? " is-connected" : ""}`} data-state={state} role="status">
            {state === "connected" ? <IconCheck aria-hidden="true" size={20} /> : state === "disconnected" ? <IconAlertCircle aria-hidden="true" size={20} /> : <IconPlugConnected aria-hidden="true" size={20} />}
            <div><strong>{statusLabel}</strong>{state === "checking" ? null : <p>{connection.message}</p>}</div>
          </div>
          <ol>
            <li>Open a terminal with Node.js 20 or newer and npm installed.</li>
            <li>Run the setup command and keep the terminal open. Allow local network access if your browser asks, then check the connection.</li>
          </ol>
          <div className="repository-agent-command-heading">
            <label>Terminal
              <select value={platform} onChange={event => onPlatformChange(event.target.value === "windows" ? "windows" : "shell")}>
                <option value="shell">macOS / Linux</option>
                <option value="windows">Windows PowerShell</option>
              </select>
            </label>
            <RepositoryAgentCopyCommand key={`${platform}:${command}`} command={command} disabled={!command || connection.preparingSetup || Boolean(connection.setupError)} />
          </div>
          {connection.preparingSetup ? <p role="status">Preparing your paired setup command…</p> : connection.setupError ? (
            <div role="alert"><p>{connection.setupError}</p><button className="ghost-button compact" onClick={() => void connection.prepareSetup()} type="button">Retry setup command</button></div>
          ) : <pre className="repository-agent-command" tabIndex={0}><code>{command}</code></pre>}
          {connection.expiresAt ? <p className="repository-agent-setup-note">Setup link expires at {new Date(connection.expiresAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}. Reopen setup for a fresh command.</p> : null}
        </div>
        <footer className="dialog-actions">
          {onUseRemote ? <button className="ghost-button repository-agent-remote-option" onClick={() => { connection.pauseChecks(); onUseRemote(); }} type="button"><IconCloud aria-hidden="true" size={15} />Use remote browser</button> : null}
          <div className="repository-agent-footer-controls">
            <button className="ghost-button" onClick={close} type="button">Done</button>
            <button className={`${feedback ? "ghost-button" : "primary-button"} repository-agent-check-button`} data-feedback={feedback === "connected" ? "success" : feedback === "disconnected" ? "error" : undefined} aria-disabled={state === "checking"} onClick={() => void checkConnection()} type="button" title="Check local agent connection">
              {feedback === "connected" ? <IconCheck aria-hidden="true" size={15} /> : feedback === "disconnected" ? <IconAlertCircle aria-hidden="true" size={15} /> : <RefreshIcon size={15} />}
              {state === "checking" ? "Checking…" : feedback === "connected" ? "Connected" : feedback === "disconnected" ? "Not connected" : "Check connection"}
            </button>
          </div>
        </footer>
      </div>
    </div>, document.body
  );
}

function RepositoryAgentCopyCommand({ command, disabled }: { command: string; disabled: boolean }) {
  const [feedback, setFeedback] = useState<"success" | "error" | null>(null);
  const requestRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => () => {
    requestRef.current += 1;
    clearTimeout(timerRef.current);
  }, []);

  async function copyCommand() {
    const request = ++requestRef.current;
    clearTimeout(timerRef.current);
    setFeedback(null);
    try {
      await navigator.clipboard.writeText(command);
      if (request !== requestRef.current) return;
      setFeedback("success");
      timerRef.current = setTimeout(() => setFeedback(null), FEEDBACK_DURATION_MS);
    } catch {
      if (request === requestRef.current) setFeedback("error");
    }
  }

  return (
    <div className="repository-agent-command-copy">
      <button className="ghost-button compact repository-agent-copy-button" data-feedback={feedback === "success" ? "success" : undefined} disabled={disabled} onClick={() => void copyCommand()} type="button">
        {feedback === "success" ? <IconCheck aria-hidden="true" size={14} /> : <CopyIcon size={14} />}
        <span aria-live="polite">{feedback === "success" ? "Copied" : "Copy command"}</span>
      </button>
      {feedback === "error" ? <p className="repository-agent-copy-feedback" role="status">Select and copy the command below.</p> : null}
    </div>
  );
}

export function RepositoryInspectSessionControls({ mode, recommendedMode, remoteAvailable, remoteReason, localConnected, busy, disabled = false, running, onStart, onStartBlank, onClose, onSetup }: {
  mode: InspectSessionMode;
  recommendedMode: InspectSessionMode;
  remoteAvailable: boolean;
  remoteReason?: string | null;
  localConnected: boolean;
  busy: boolean;
  disabled?: boolean;
  running: boolean;
  onStart: (mode: InspectSessionMode) => void;
  onStartBlank?: (mode: InspectSessionMode) => void;
  onClose: () => void;
  onSetup: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [selectedMode, setSelectedMode] = useState<InspectSessionMode | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const { menuStyle } = useSplitActionMenu(open, rootRef, menuRef);
  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: Event) => {
      if (!rootRef.current?.contains(event.target as Node) && !menuRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") { event.preventDefault(); event.stopImmediatePropagation(); setOpen(false); toggleRef.current?.focus({ preventScroll: true }); }
      else if (event.key === "Tab" && menuRef.current?.contains(event.target as Node)) { event.preventDefault(); event.stopImmediatePropagation(); setOpen(false); toggleRef.current?.focus({ preventScroll: true }); }
      else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key) && menuRef.current?.contains(event.target as Node)) {
        event.preventDefault();
        const items = Array.from(menuRef.current.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
        const index = items.indexOf(document.activeElement as HTMLButtonElement);
        items[event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
      }
    };
    const frame = requestAnimationFrame(() => menuRef.current?.querySelector<HTMLButtonElement>("button:not(:disabled)")?.focus());
    document.addEventListener("pointerdown", closeOutside);
    document.addEventListener("focusin", closeOutside);
    window.addEventListener("keydown", onKey, true);
    return () => { cancelAnimationFrame(frame); document.removeEventListener("pointerdown", closeOutside); document.removeEventListener("focusin", closeOutside); window.removeEventListener("keydown", onKey, true); };
  }, [open]);
  useEffect(() => { if (busy) setOpen(false); }, [busy]);
  const choice = running ? mode : selectedMode || recommendedMode;
  return <div className="repository-session-controls">
    <div className="repository-session-split" ref={rootRef}>
      <button className="ghost-button compact" disabled={disabled || busy || (!running && choice === "remote" && !remoteAvailable)} onClick={() => running ? onClose() : choice === "local" && !localConnected ? onSetup() : onStart(choice)} type="button" title={!running && choice === "remote" ? remoteReason || "Start a browser in the Test Engine" : undefined}>
        {choice === "local" ? <IconDeviceDesktop size={16} /> : <IconCloud size={16} />}<span>{busy ? "Connecting…" : running ? "Close browser" : choice === "local" ? "Local session" : "Remote browser"}</span>
      </button>
      <button className="ghost-button compact repository-session-toggle" ref={toggleRef} disabled={disabled || busy || running} aria-label="Choose inspection browser session" aria-haspopup="listbox" aria-expanded={open} aria-controls={menuId} id={`${menuId}-trigger`} onClick={() => setOpen(value => !value)} onKeyDown={event => { if (["ArrowDown", "ArrowUp"].includes(event.key)) { event.preventDefault(); setOpen(true); } }} type="button"><IconChevronDown size={14} /></button>
    </div>
    {!running && onStartBlank ? <button className="ghost-button compact" disabled={disabled || busy || (choice === "remote" && !remoteAvailable)} onClick={() => choice === "local" && !localConnected ? onSetup() : onStartBlank(choice)} title={`Open a blank ${choice} browser without navigating to Page URL`} type="button">Open blank browser</button> : null}
    {open ? createPortal(<div className="repository-session-menu" role="listbox" aria-label="Inspection browser sessions" id={menuId} ref={menuRef} style={menuStyle} data-dialog-popover-owner={`${menuId}-trigger`}>
      <button role="option" aria-selected={choice === "local"} onClick={() => { setSelectedMode("local"); setOpen(false); if (localConnected) onStart("local"); else onSetup(); }} type="button"><IconDeviceDesktop size={18} /><span><strong>Local session {localConnected ? <small>Recommended</small> : null}</strong><span>{localConnected ? "Use your connected agent and local network." : "Connect the agent on this computer."}</span></span></button>
      <button role="option" aria-selected={choice === "remote"} disabled={!remoteAvailable} onClick={() => { setSelectedMode("remote"); setOpen(false); onStart("remote"); }} type="button"><IconCloud size={18} /><span><strong>Remote browser session {!localConnected && remoteAvailable ? <small>Recommended</small> : null}</strong><span>{remoteAvailable ? "Use the workspace Test Engine. No local setup." : remoteReason || "Remote browser is not available."}</span></span></button>
    </div>, document.body) : null}
  </div>;
}
