import { useCallback, useEffect, useRef, useState } from "react";
import { repositoryInspectionApi } from "../lib/repositoryInspectionApi";
import { getPairedAgentToken } from "../lib/localAgentPairing";

export type RepositoryLocalAgent = { publicBaseUrl: string; token: string; localExecution?: boolean; agentId?: string };
export type RepositoryAgentState = "unchecked" | "checking" | "connected" | "disconnected";
const AGENT_BASE_URL = "http://127.0.0.1:4311";

export function useRepositoryInspectAgent(enabled: boolean, projectId: string) {
  const [state, setState] = useState<RepositoryAgentState>("unchecked");
  const [agent, setAgent] = useState<RepositoryLocalAgent | null>(null);
  const [message, setMessage] = useState("Connect the inspection agent on this computer to use a local browser.");
  const [setupOpen, setSetupOpen] = useState(false);
  const [setup, setSetup] = useState<{ download_url: string; expires_at: string; projectId: string } | null>(null);
  const [setupError, setSetupError] = useState("");
  const [preparingSetup, setPreparingSetup] = useState(false);
  const [optedIn, setOptedIn] = useState(false);
  const controllerRef = useRef<AbortController | null>(null);
  const setupControllerRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(false);
  const scopeRef = useRef({ enabled, projectId });
  scopeRef.current = { enabled, projectId };
  const tokenRef = useRef("");

  const isCurrentScope = useCallback(() => mountedRef.current && enabled && Boolean(projectId)
    && scopeRef.current.enabled === enabled && scopeRef.current.projectId === projectId, [enabled, projectId]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      controllerRef.current?.abort();
      setupControllerRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    controllerRef.current?.abort();
    setupControllerRef.current?.abort();
    setAgent(null);
    setState("unchecked");
    setMessage("Connect the inspection agent on this computer to use a local browser.");
    setSetup(null);
    setSetupError("");
    setPreparingSetup(false);
    setSetupOpen(false);
    setOptedIn(false);
    return () => {
      controllerRef.current?.abort();
      setupControllerRef.current?.abort();
    };
  }, [enabled, projectId]);

  const ensureToken = useCallback(() => {
    if (!tokenRef.current) tokenRef.current = getPairedAgentToken();
    return tokenRef.current;
  }, []);

  const check = useCallback(async (silent = false): Promise<RepositoryLocalAgent | null | undefined> => {
    if (!isCurrentScope()) return;
    if (silent && controllerRef.current && !controllerRef.current.signal.aborted) return;
    const pairingToken = ensureToken();
    setOptedIn(true);
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    if (!silent) setState("checking");
    try {
      const response = await fetch(`${AGENT_BASE_URL}/api/v1/recorder/agent/status`, {
        cache: "no-store", credentials: "omit",
        headers: { "X-HelloTest-Agent-Token": pairingToken },
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(3500)])
      });
      const status = await response.json().catch(() => null);
      if (!response.ok || status?.ready !== true || status?.service !== "hellotest-inspection-agent" || status?.protocol_version !== 1) {
        throw new Error(response.status === 401 || response.status === 403
          ? "The agent is not paired with this workspace. Restart it with the command below."
          : status?.message || "The agent responded but its inspection browser is not ready. Restart it with the command below.");
      }
      if (controller.signal.aborted || !isCurrentScope()) return;
      const connected = { publicBaseUrl: AGENT_BASE_URL, token: pairingToken, agentId: status.agent_id, localExecution: Boolean(status.agent_id) && status.capabilities?.local_execution === true && status.execution_protocol_version === 1 };
      setAgent(connected);
      setState("connected");
      setMessage(connected.localExecution
        ? "Ready for browser inspection, recording, and local case or suite execution. Local run results appear in Test Runs."
        : "Ready for browser inspection. This older agent cannot execute saved cases. Stop it and run the updated setup command below to enable local runs.");
      return connected;
    } catch (error) {
      if (controller.signal.aborted || !isCurrentScope()) return;
      setAgent(null);
      setState("disconnected");
      setMessage(error instanceof Error && !["TypeError", "TimeoutError"].includes(error.name)
        ? error.message
        : "The local agent is unavailable or this browser blocked the connection. If an agent was started for another HelloTest address, stop it and run this command again. Allow local network access if prompted. You can use a remote browser without a local agent.");
      return null;
    } finally {
      if (controllerRef.current === controller) controllerRef.current = null;
    }
  }, [isCurrentScope, ensureToken]);

  const prepareSetup = useCallback(async () => {
    if (!isCurrentScope()) return;
    setupControllerRef.current?.abort();
    const controller = new AbortController();
    setupControllerRef.current = controller;
    const isCurrentRequest = () => !controller.signal.aborted && isCurrentScope() && setupControllerRef.current === controller;
    setPreparingSetup(true);
    setSetup(null);
    setSetupError("");
    try {
      const result = await repositoryInspectionApi.localAgentSetup({ project_id: projectId, origin: window.location.origin, agent_token: ensureToken() }, { signal: controller.signal });
      if (isCurrentRequest()) setSetup({ ...result, projectId });
    } catch (error) {
      if (isCurrentRequest()) setSetupError(error instanceof Error ? error.message : "Unable to prepare the local agent setup. Try again, or use a remote session.");
    } finally { if (isCurrentRequest()) setPreparingSetup(false); }
  }, [isCurrentScope, projectId, ensureToken]);

  const openSetup = useCallback(() => {
    if (!isCurrentScope()) return;
    setSetupOpen(true);
    void prepareSetup();
    void check();
  }, [check, prepareSetup, isCurrentScope]);

  const pauseChecks = useCallback(() => {
    if (!mountedRef.current) return;
    controllerRef.current?.abort();
    setOptedIn(false);
    setAgent(null);
    setState("unchecked");
    setSetupOpen(false);
    setMessage("Local connection checks are paused. Open agent setup to connect this computer again.");
  }, []);

  useEffect(() => {
    if (!enabled || !optedIn) return;
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      clearTimeout(timer);
      if (disposed || !isCurrentScope()) return;
      if (document.visibilityState !== "visible" || !navigator.onLine) {
        controllerRef.current?.abort();
        setAgent(null);
        setState("disconnected");
        setMessage("Connection checks are paused while this workspace is hidden or offline.");
        return;
      }
      timer = setTimeout(async () => { await check(true); schedule(); }, setupOpen ? 4000 : 15000);
    };
    const resume = () => {
      if (disposed || !isCurrentScope()) return;
      if (document.visibilityState === "visible" && navigator.onLine) void check(true);
      schedule();
    };
    schedule();
    document.addEventListener("visibilitychange", resume);
    window.addEventListener("online", resume);
    window.addEventListener("offline", schedule);
    return () => {
      disposed = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", resume);
      window.removeEventListener("online", resume);
      window.removeEventListener("offline", schedule);
    };
  }, [enabled, optedIn, setupOpen, check, isCurrentScope]);

  const runnerPairingCommand = useCallback((platform: "shell" | "windows") => {
    if (!isCurrentScope()) return "";
    const token=ensureToken(), origin=window.location.origin;
    if(platform === "windows")return `$env:HELLOTEST_INSPECTOR_TOKEN='${token}'; $env:TESTENGINE_CORS_ORIGINS='${origin.replace(/'/g,"''")}'; .\\local-run\\bin\\start-host-recorder.cmd`;
    return `HELLOTEST_INSPECTOR_TOKEN='${token}' TESTENGINE_CORS_ORIGINS='${origin.replace(/'/g,"'\\''")}' ./local-run/bin/start-host-recorder.sh`;
  }, [ensureToken, isCurrentScope]);
  const currentSetup = enabled && setup?.projectId === projectId ? setup : null;
  const url = currentSetup?.download_url || "";
  const command = url ? `curl --fail --location '${url.replace(/'/g, "'\\''")}' --output "\${TMPDIR:-/tmp}/hellotest-inspection-agent.mjs" && node "\${TMPDIR:-/tmp}/hellotest-inspection-agent.mjs"` : "";
  const windowsCommand = url ? `$agentFile = Join-Path $env:TEMP 'hellotest-inspection-agent.mjs'; Invoke-WebRequest -Uri '${url.replace(/'/g, "''")}' -OutFile $agentFile; if ($?) { node $agentFile }` : "";
  return { state, agent, message, setupOpen: enabled && setupOpen, setSetupOpen, openSetup, pauseChecks, check, command, windowsCommand, runnerPairingCommand, setupError, preparingSetup, prepareSetup, expiresAt: currentSetup?.expires_at };
}
