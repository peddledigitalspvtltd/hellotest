const { networkFailureCode } = require('@hellotest/platform/backend/src/utils/serviceErrors');
const browserTransportMessages = Object.freeze({
  AUTOMATION_BROWSER_ENGINE_AUTHENTICATION_FAILED: 'TestEngine rejected the browser connection (HTTP 401). Check that HelloTest and TestEngine use the same shared secret, then reconnect before rebuilding.',
  AUTOMATION_BROWSER_ENGINE_ACCESS_DENIED: 'TestEngine denied the browser connection (HTTP 403). Check the engine access policy and paired browser authorization, then reconnect before rebuilding.',
  AUTOMATION_BROWSER_SESSION_EXPIRED: 'The automation browser session expired or is unavailable. Reconnect and review the current application state before rebuilding.',
  AUTOMATION_BROWSER_ENGINE_UNAVAILABLE: 'The browser connection to TestEngine is unavailable. Check the engine connection and review the current application state before rebuilding.',
  AUTOMATION_BROWSER_PROTOCOL_INVALID: 'TestEngine returned an incompatible browser response. Check that HelloTest and TestEngine use compatible versions, then reconnect before rebuilding.',
  AUTOMATION_BROWSER_PRIVATE_TARGET: 'The remote TestEngine cannot open this private Start URL. Use a paired browser or ask an administrator to configure an exact origin route.',
  AUTOMATION_BROWSER_TARGET_DNS: 'The browser could not resolve the Start URL. Check the application hostname, worker DNS, or VPN connection.',
  AUTOMATION_BROWSER_TARGET_INVALID: 'TestEngine rejected the Start URL or its configured origin route. Check that it is a valid HTTP(S) address.',
  AUTOMATION_BROWSER_RUNTIME_MISSING: 'TestEngine does not have the required Chromium revision. Rebuild the browser worker or update the paired agent.',
  AUTOMATION_BROWSER_STARTUP_INPUT_INVALID: 'TestEngine rejected the browser startup settings. Check the configured browser timeouts and selected inputs.',
  AUTOMATION_BROWSER_RUNTIME_INITIALIZATION_FAILED: 'TestEngine could not initialize its browser runtime. Check the worker logs and browser installation before reconnecting.',
  BROWSER_TRANSPORT_TIMEOUT: 'The browser request to TestEngine reached its transport deadline. Review the current application state before rebuilding.'
});

const entryCodes = Object.freeze({
  INSPECTION_PRIVATE_TARGET: 'AUTOMATION_BROWSER_PRIVATE_TARGET',
  INSPECTION_DNS_FAILED: 'AUTOMATION_BROWSER_TARGET_DNS',
  INSPECTION_DNS_UNAVAILABLE: 'AUTOMATION_BROWSER_ENGINE_UNAVAILABLE',
  INSPECTION_URL_INVALID: 'AUTOMATION_BROWSER_TARGET_INVALID',
  PLAYWRIGHT_BROWSER_MISSING: 'AUTOMATION_BROWSER_RUNTIME_MISSING',
  PLAYWRIGHT_INITIALIZATION_INPUT_INVALID: 'AUTOMATION_BROWSER_STARTUP_INPUT_INVALID',
  PLAYWRIGHT_INITIALIZATION_FAILED: 'AUTOMATION_BROWSER_RUNTIME_INITIALIZATION_FAILED'
});

function browserStartupRejection(payload, id, status) {
  if (payload?.jsonrpc !== '2.0' || payload.id !== id || payload.error?.code !== -32602 && payload.error?.code !== -32000) return;
  // Before the typed code shipped, the worker reported this particular policy
  // rejection as a valid HTTP 200 JSON-RPC error.
  const privateMessages = [
    'This address is private to the Test Engine. Use a connected local session, or ask an administrator to allow this exact hostname.',
    'The remote inspection destination resolves to a private network. Use a local session for private applications.'
  ];
  const entryCode = payload.error.data?.entry_code ?? (privateMessages.includes(payload.error.message) ? 'INSPECTION_PRIVATE_TARGET' : undefined);
  if (!Object.hasOwn(entryCodes, entryCode)) return;
  const code = entryCodes[entryCode];
  return Object.assign(new Error(browserTransportMessages[code]), {
    code, publicMessage: browserTransportMessages[code], nonRetryable: true,
    statusCode: ['INSPECTION_DNS_UNAVAILABLE', 'PLAYWRIGHT_BROWSER_MISSING', 'PLAYWRIGHT_INITIALIZATION_FAILED'].includes(entryCode) ? 503 : 422,
    upstreamStatusCode: status, browser_http_status: status, browser_content_type: 'application/json', failure_stage: 'browser_startup', effect_dispatched: false,
    outcome_unknown: false, action_outcome: 'not_attempted', retry_safe: entryCode === 'INSPECTION_DNS_UNAVAILABLE'
  });
}

function browserTransportError(status, { method, protocol = false, timeout = false, cause, tool, contentType } = {}) {
  const responseReceived = Number.isInteger(status);
  const httpError = responseReceived && status >= 400 && status <= 599;
  const transportCode = networkFailureCode(cause);
  const operation = ['initialize','notifications/initialized','tools/list','tools/call'].includes(method) ? method : 'browser request';
  const path = typeof tool === 'string' && /^browser_[a-z0-9_]{1,48}$/.test(tool) ? `/browser_tools/${tool}` : '/browser_transport';
  const code = timeout ? 'BROWSER_TRANSPORT_TIMEOUT' : protocol ? 'AUTOMATION_BROWSER_PROTOCOL_INVALID'
    : status === 401 ? 'AUTOMATION_BROWSER_ENGINE_AUTHENTICATION_FAILED'
      : status === 403 ? 'AUTOMATION_BROWSER_ENGINE_ACCESS_DENIED'
        : [404, 410].includes(status) && method !== 'initialize' ? 'AUTOMATION_BROWSER_SESSION_EXPIRED'
          : 'AUTOMATION_BROWSER_ENGINE_UNAVAILABLE';
  const media = String(contentType || '').split(';', 1)[0].trim().toLowerCase();
  const safeMedia = /^[a-z0-9.+-]{1,40}\/[a-z0-9.+-]{1,40}$/.test(media) ? media : null;
  const detail = timeout ? `TestEngine ${operation} did not finish within its transport deadline${responseReceived ? ` after HTTP ${status} headers` : ' before an HTTP response was received'}.`
    : protocol ? `TestEngine ${operation} returned an invalid MCP response${responseReceived ? ` with HTTP ${status}` : ''}${safeMedia ? ` (${safeMedia})` : ''}.`
      : httpError ? `TestEngine returned HTTP ${status} for ${operation}.`
        : `${responseReceived ? `TestEngine's HTTP ${status} response was interrupted` : 'No HTTP response was received from TestEngine'} for ${operation}${transportCode ? ` (${transportCode})` : ''}.`;
  return Object.assign(new Error(browserTransportMessages[code]), {
    code, statusCode: timeout ? 504 : protocol ? 502 : httpError ? status : 503, nonRetryable: true,
    ...(timeout ? {name:'TimeoutError'} : {}),
    publicMessage: browserTransportMessages[code],
    validation_errors: [{path,keyword:timeout?'browser_transport_timeout':protocol?'browser_protocol_invalid':httpError?'browser_http_error':'browser_network_error',message:detail}],
    // A rejected request is not a browser receipt. Do not grant permission to
    // replay a mutation or automatically start a replacement browser session.
    retry_safe: false,
    ...(responseReceived ? { browser_http_status: status } : {}),
    ...(safeMedia ? { browser_content_type: safeMedia } : {}),
    ...(httpError ? { upstreamStatusCode: status } : {}),
    ...(transportCode ? {transport_error_code:transportCode} : {})
  });
}

const isBrowserTransportError = error => Object.hasOwn(browserTransportMessages, error?.code);
const browserStartupDiagnostics = error => {
  if (error?.failure_stage !== 'browser_startup' || !isBrowserTransportError(error)) return {};
  const status = error.browser_http_status ?? error.upstreamStatusCode;
  return {
    ...(Number.isInteger(status) && status >= 100 && status <= 599 ? { browser_http_status: status } : {}),
    ...(/^[a-z0-9.+-]{1,40}\/[a-z0-9.+-]{1,40}$/.test(error.browser_content_type || '') ? { browser_content_type: error.browser_content_type } : {})
  };
};
module.exports = { browserTransportError, browserTransportMessages, browserStartupRejection, browserStartupDiagnostics, isBrowserTransportError };
