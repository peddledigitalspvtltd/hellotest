const { setTimeout: delay } = require('node:timers/promises');
const client = require('./automationUpstreamMcpClient');
const { browserEntryError } = require('../browser/automationBrowserEntry');

function transientHandshake(error) {
  return error?.code === 'BROWSER_TRANSPORT_TIMEOUT' || error?.code === 'AUTOMATION_BROWSER_ENGINE_UNAVAILABLE'
    && [408,425,429,500,502,503,504].includes(error.statusCode);
}

const gatewayRecoveryDelays = [400, 3_000, 8_000, 12_000];

// This boundary encloses only initialize, initialized and tools/list. A new
// session is safe here because no page navigation, model turn or case action
// has started. No tools/call is ever replayed by this policy.
async function connectPreviewBrowser(options,{retryStartup,onProgress,beforeConnect,requireInspectionTools=false,waitForRetry=delay}) {
  const connect = async () => {
    await beforeConnect();
    const browser = await client.connectUpstreamPlaywright(options);
    try {
      if (requireInspectionTools) assertBrowserCapabilities(browser);
      return browser;
    } catch (error) {
      await browser.close();
      throw error;
    }
  };
  try {
    for (let attempt = 0;; attempt++) {
      options.signal?.throwIfAborted();
      try { return await connect(); }
      catch (error) {
        options.signal?.throwIfAborted();
        const gatewayUnavailable = error?.code === 'AUTOMATION_BROWSER_ENGINE_UNAVAILABLE' && [502,503,504].includes(error.statusCode);
        const waitMs = gatewayUnavailable ? gatewayRecoveryDelays[attempt] : attempt === 0 ? gatewayRecoveryDelays[0] : undefined;
        if (!retryStartup || !transientHandshake(error) || waitMs === undefined) throw error;
        await onProgress({phase:'automation.agent.browser.startup_retry',level:'warning',
          message:'Waiting for TestEngine before opening the application.',
          details:{error_code:error.code,browser_startup_attempt:attempt+2,retry_delay_ms:waitMs}});
        options.signal?.throwIfAborted();
        await waitForRetry(waitMs,undefined,{signal:options.signal});
      }
    }
  } catch (error) {
    options.signal?.throwIfAborted();
    if (Object.isExtensible(error) && /^(?:AUTOMATION_(?:UPSTREAM_MCP|BROWSER)|BROWSER_TRANSPORT|PAIRED_BROWSER)/.test(error.code || '')) {
      Object.assign(error, { failure_stage: 'browser_startup', effect_dispatched: false, outcome_unknown: false });
    }
    throw error;
  }
}

function assertBrowserCapabilities(browser) {
  const available = new Set(browser.tools.map(tool => tool.name));
  if (!available.has('browser_navigate') || !available.has('browser_snapshot')) throw browserEntryError(
    'AUTOMATION_UPSTREAM_MCP_UNSUPPORTED', 'The connected browser must support navigation and accessibility snapshots. Update TestEngine or the paired agent.', 503
  );
}

module.exports={connectPreviewBrowser};
