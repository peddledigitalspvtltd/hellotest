const { randomUUID } = require('node:crypto');
const { fingerprint, verificationFailure: fail, isInteractiveOperation: interaction } = require("./automationVerificationContract");
const { validateVerificationReceipt } = require("./automationVerificationReceipt");
const { prepareVerificationSections } = require("./automationVerificationSections");
const { applyLocatorRepair } = require("./automationVerificationLocatorRepair");
const { isCriticalAutomationError } = require("../build/automationProgressDiagnostics");
/** One explicit verification, at most one diagnosis and one bounded repair.
 * No whole-case provider regeneration, silent data changes or uncertain replay. */
async function runVerificationPipeline({ mode = 'generate_only', driver = 'mcp', executionDriver = 'native', sourceState = 'saved', sections, parameters, startUrl, signal, run, prepareRun, diagnose, commitRepair, assertCurrent = async () => { }, onProgress = async () => { } }) {
    if (!['native', 'playwright_test_cli'].includes(executionDriver))
        throw fail('AUTOMATION_VERIFICATION_DRIVER_INVALID', 'Choose a supported isolated execution driver.');
    const draft = sourceState === 'draft';
    const originalAvailable = draft ? 'The generated draft remains available.' : 'Confirmed generation remains saved.';
    let current = structuredClone(sections), attempts = 0, repairs = 0, receiptPending = false;
    let summary = { mode, status: 'not_requested', phase: 'complete', attempts, repair_count: repairs, driver, execution_driver: executionDriver, browser: 'chromium', source_fingerprint: fingerprint(current), message: draft ? 'The generated draft is available for review.' : 'Instructions are saved; a separate run has not been requested.' };
    if (mode === 'generate_only')
        return summary;
    const assertActiveCurrent = async () => {
        signal?.throwIfAborted();
        await assertCurrent();
        signal?.throwIfAborted();
    };
    const report = async (status, phase, message, extra = {}) => { summary = { ...summary, status, phase, message, attempts, repair_count: repairs, ...extra }; await onProgress(structuredClone(summary)); };
    const execute = async (policy) => {
        await assertActiveCurrent();
        attempts++;
        const verificationId = randomUUID();
        // The current receipt fields must never describe an earlier run while a
        // new attempt is being dispatched or its outcome is unavailable.
        for (const key of ['execution_status', 'replay_safe', 'completed_operations', 'assertion_count', 'duration_ms', 'failure', 'outcome_unknown']) delete summary[key];
        await report('running', attempts === 1 ? 'verify' : 'rerun', attempts === 1 ? `Running the ${draft ? 'draft' : 'saved'} instructions in a fresh browser.` : 'Running the bounded locator repair in a fresh browser.', { verification_id: verificationId });
        // Resolve read-only transport dependencies before the final freshness
        // check. Progress persistence and integration lookup can both await.
        const dispatch = prepareRun ? await prepareRun() : run;
        await assertActiveCurrent();
        receiptPending = true;
        const receipt = await dispatch({ schema_version: 1, verification_id: verificationId, lease_token: randomUUID(), start_url: startUrl, execution_driver: executionDriver, parameters: structuredClone(parameters), sections: current.map(({ step_id, automation_code, operations }) => ({ step_id, automation_code, operations })), timeout_ms: 60000, replay_policy: policy });
        validateVerificationReceipt(receipt, verificationId, current, executionDriver);
        receiptPending = false;
        const failure = receipt.failure;
        summary = { ...summary, ...(attempts===1?{first_attempt_status:receipt.status}:{}), execution_status: receipt.status, replay_safe: receipt.replay_safe, completed_operations: Number(receipt.completed_operations) || 0, assertion_count: Number(receipt.assertion_count) || 0, duration_ms: Number(receipt.duration_ms) || 0, ...(failure ? { failure: { step_id: failure.step_id, operation_index: failure.operation_index, code: failure.code, action_outcome: failure.action_outcome } } : { failure: undefined }) };
        await assertActiveCurrent();
        return receipt;
    };
    const incompleteResult = receipt => {
        const uncertain = ['unknown', 'timed_out', 'cancelled'].includes(receipt.status);
        const original = repairs && !draft ? 'Original saved instructions were retained.' : originalAvailable;
        return {
            status: uncertain || receipt.status === 'skipped' ? 'blocked' : 'failed',
            message: uncertain
                ? `The isolated run ${receipt.status === 'cancelled' ? 'was cancelled' : receipt.status === 'timed_out' ? 'timed out' : 'has an unknown outcome'}. Inspect the application and reconcile this run before starting another; no automatic replay was attempted. ${original}`
                : receipt.status === 'skipped'
                    ? `The isolated run needs a verified fixture reset before execution. ${original}`
                    : repairs ? `The repaired candidate did not pass. ${original}` : `The isolated run did not pass. ${original}`
        };
    };
    try {
        let receipt = await execute({ mode: 'authorized_run', allow_mutations: true });
        if (receipt.status === 'passed' && receipt.verification_status === 'verified') {
            await report('passed', 'complete', `The exact ${draft ? 'draft' : 'saved'} instructions passed an isolated Chromium run with one set of resolved inputs.`);
            return summary;
        }
        if (mode !== 'verify_repair' || !receipt.failure || ['unknown', 'cancelled', 'timed_out'].includes(receipt.status)) {
            const result = incompleteResult(receipt);
            await report(result.status, 'complete', result.message);
            return summary;
        }
        const failure = receipt.failure;
        // Never repair an oracle or an unknown mutation. A lookup failed before the
        // interaction is the only first version repair boundary.
        const failedOperation = current.find(section => section.step_id === failure.step_id)?.operations[failure.operation_index - 1];
        if (!failedOperation?.arguments.locator || !interaction(failedOperation) || failure.action_outcome !== 'not_attempted' || failure.code !== 'AUTOMATION_VERIFICATION_LOCATOR_UNRESOLVED' || !receipt.snapshot) {
            await report('blocked', 'complete', 'This failure needs review; its assertion, data or application behavior cannot be changed automatically.');
            return summary;
        }
        if (receipt.completed_interactions !== 0 || receipt.replay_safe !== true) {
            await report('blocked', 'complete', 'A locator lookup failed without safe replay evidence. Another run needs a verified fixture reset; no model repair or source change was attempted.');
            return summary;
        }
        await report('running', 'diagnose', 'Reviewing the failed operation against its authored requirement and current browser evidence.');
        let proposal;
        try {
            signal?.throwIfAborted();
            proposal = await diagnose({ sections: structuredClone(current), failure: structuredClone(failure), snapshot: structuredClone(receipt.snapshot) });
            signal?.throwIfAborted();
        }
        catch (error) {
            if (error instanceof SyntaxError || error?.code === 'AI_INVALID_JSON')
                throw fail('AUTOMATION_VERIFICATION_REPAIR_INVALID', 'The locator diagnosis did not return a supported repair proposal.');
            throw error;
        }
        const candidate = applyLocatorRepair(current, failure, proposal, receipt.snapshot);
        if (!candidate) {
            await report('blocked', 'complete', 'No supported locator repair was established from the observed evidence.', { error_code: 'AUTOMATION_VERIFICATION_REPAIR_INVALID' });
            return summary;
        }
        const previous = current;
        current = candidate;
        repairs = 1;
        await report('running', 'repair', 'Prepared one locator correction while preserving actions, data and assertions.');
        receipt = await execute({ mode: 'authorized_run', allow_mutations: true });
        if (receipt.status === 'passed' && receipt.verification_status === 'verified') {
            await assertActiveCurrent();
            await commitRepair({ before: previous, after: current });
            await assertActiveCurrent();
            await report('passed', 'complete', draft ? 'The bounded locator repair passed an isolated run. The repaired draft is available for review.' : 'The bounded locator repair passed an isolated run and was saved.', { source_fingerprint: fingerprint(current) });
        }
        else {
            const result = incompleteResult(receipt);
            await report(result.status, 'complete', result.message, { source_fingerprint: fingerprint(previous) });
        }
        return summary;
    }
    catch (error) {
        if (signal?.aborted || isCriticalAutomationError(error))
            throw signal?.reason || error;
        await report('blocked', 'complete', receiptPending
            ? `The isolated run did not return a trustworthy receipt. Reconcile its application outcome before another run. ${originalAvailable}`
            : `Verification could not establish a result for the current instructions. ${originalAvailable}`,
        { ...(receiptPending ? { outcome_unknown: true } : {}), error_code: /^[A-Z][A-Z0-9_]{1,99}$/.test(error?.code || '') ? error.code : 'AUTOMATION_VERIFICATION_UNAVAILABLE' });
        return summary;
    }
}
module.exports = { prepareVerificationSections, applyLocatorRepair, runVerificationPipeline, fingerprint, validateVerificationReceipt };
