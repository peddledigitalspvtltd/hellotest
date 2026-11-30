import type { AgenticWorkflowNodeData } from '@hellotest/platform/frontend/src/types';

export function workflowAutomationSettings(data?: AgenticWorkflowNodeData) {
  const apiOnly = data?.automationRuntime === 'api';
  const browserMode = String(data?.automationBrowserMode ?? (data?.inspectBrowser === false ? 'offline' : 'read_only'));
  const verificationMode = String(data?.automationVerificationMode || 'generate_only');
  const verificationRequested = verificationMode === 'verify' || verificationMode === 'verify_cli' || verificationMode === 'verify_repair';
  const canVerifyWeb = !apiOnly && browserMode === 'perform_steps' && Boolean(data?.testEnvironmentId);
  return { apiOnly, browserMode, verificationMode, verificationRequested, canVerifyWeb };
}
