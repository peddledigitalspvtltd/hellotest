const { isDeepStrictEqual } = require('node:util');
const { parse } = require('acorn');
const { deriveProgramTools } = require("../build/automationProgramTools");
const { compileRecordedProgram, recordedRoleNameParameter } = require("../browser/automationRecordedProgram");
const { referenceKey,parameterReference } = require("../parameters/automationBrowserParameters");
const {parameterTemplateParts}=require("../parameters/automationParameterTemplates");
const { normalizeLegacyFieldValidationSyntax } = require("../build/automationFieldValidity");
const { selectionLocatorNameBinding } = require("../build/automationOptionParameterBinding");
const { verificationFailure: fail } = require("./automationVerificationContract");
const { compileNativePlaywrightPlan } = require("./automationNativePlaywrightPlan.generated");
const semanticLocators = new Set(['getByRole', 'getByLabel', 'getByText', 'getByPlaceholder', 'getByTitle', 'getByAltText']);

// Match TestEngine's proof of equivalence. Playwright treats omitted exact as
// false. Only these fixed native locator options can differ in spelling.
function locatorOptions(node) {
    const callee = node.callee;
    const method = callee?.property?.name;
    if (node.type !== 'CallExpression' || node.optional || callee?.type !== 'MemberExpression' || callee.computed || callee.optional
        || !semanticLocators.has(method) || node.arguments.length < 1 || node.arguments.length > 2)
        return null;
    const options = node.arguments[1];
    if (options && options.type !== 'ObjectExpression') return null;
    let exact = false, name;
    const seen = new Set();
    for (const property of options?.properties || []) {
        const key = property.key?.name ?? property.key?.value;
        if (property.type !== 'Property' || property.kind !== 'init' || property.computed || property.method || property.shorthand
            || seen.has(key)) return null;
        seen.add(key);
        const value = property.value.value;
        if (key === 'exact' && property.value.type === 'Literal' && typeof value === 'boolean') exact = value;
        else if (key === 'name' && method === 'getByRole' && property.value.type === 'Literal' && typeof value === 'string') name = value;
        else if (key === 'name' && method === 'getByRole' && property.value.type === 'MemberExpression') name = property.value;
        else return null;
    }
    return [node.arguments[0], { type: 'VerificationLocatorOptions', exact, name }];
}

function syntax(value) {
    if (Array.isArray(value)) return value.map(syntax);
    if (!value || typeof value !== 'object') return value;
    const options = locatorOptions(value);
    return Object.fromEntries(Object.entries(value).filter(([key]) => !['start', 'end', 'loc', 'raw'].includes(key))
        .map(([key, item]) => [key, syntax(key === 'arguments' && options ? options : item)]));
}
const ast = source => syntax(parse(source, { ecmaVersion: 'latest', sourceType: 'module', allowAwaitOutsideFunction: true }));
function prepareVerificationSections(steps, resolver, { allowLegacyFieldValidationRequirements = false, sourceOnly = false } = {}) {
    if (!Array.isArray(steps) || !steps.length || steps.length > 50)
        throw fail('AUTOMATION_VERIFICATION_UNSUPPORTED', 'Verification supports one to fifty complete linear web sections.');
    const parameters = Object.create(null), sections = [];
    for (const step of steps) {
        const flags = new Set(String(step.automation_code || '').match(/^\s*\/\/\s*@hellotest-options\s+([^\r\n]*)/i)?.[1].split(/\s+/) || []);
        if (step.step_type !== 'web' || typeof step.automation_code !== 'string' || flags.has('skip') || flags.has('optional'))
            throw fail('AUTOMATION_VERIFICATION_UNSUPPORTED', 'This case includes source or execution options that the isolated verifier cannot reproduce faithfully.');
        let operations = deriveProgramTools({ payload: { steps: [{ step_id: step.id, automation_code: step.automation_code }] }, execution: { required: true, step_id: step.id } });
        // Preserve the saved representation of whole parameter bindings. Lowering
        // recognizes params["r.name"] as @r.name; restore that expression only when
        // it occurs in this exact statement, then require full AST equivalence.
        if (operations) {
            const statements = parse(step.automation_code, { ecmaVersion: 'latest', sourceType: 'module', allowAwaitOutsideFunction: true }).body.filter(node => node.type === 'ExpressionStatement');
            if (statements.length === operations.length)
                for (let index = 0; index < operations.length; index++) {
                    const operation = operations[index], field = operation.name === 'browser_navigate' ? 'url' : operation.name === 'browser_press_key' ? 'key' : 'value', key = referenceKey(operation.arguments[field]);
                    if (!key)
                        continue;
                    const pending = [statements[index]], bindings = [];
                    while (pending.length) {
                        const node = pending.pop();
                        if (!node || typeof node !== 'object')
                            continue;
                        if (node.type === 'MemberExpression' && node.computed && node.object?.name === 'params' && node.property?.type === 'Literal' && referenceKey(`params[${JSON.stringify(node.property.value)}]`) === key)
                            bindings.push(node);
                        for (const value of Object.values(node))
                            if (Array.isArray(value))
                                pending.push(...value);
                            else if (value && typeof value === 'object')
                                pending.push(value);
                    }
                    if (bindings.length === 1)
                        operation.arguments[field] = `params[${JSON.stringify(key)}]`;
                }
        }
        const compiled = operations && compileRecordedProgram(operations);
        let recorded = false;
        if (compiled) {
            const sourceSyntax = ast(step.automation_code);
            // Retained requirement inspection still uses exact recorded tools.
            const comparableSource = allowLegacyFieldValidationRequirements ? normalizeLegacyFieldValidationSyntax(sourceSyntax) : sourceSyntax;
            const inline = compileRecordedProgram(operations, { layout: 'inline' });
            recorded = isDeepStrictEqual(comparableSource, ast(compiled.source)) || Boolean(inline && isDeepStrictEqual(comparableSource, ast(inline.source)));
        }
        const native = !recorded && !sourceOnly ? compileNativePlaywrightPlan(step.automation_code) : null;
        if (!recorded && !native) {
            const order = Number(step.step_order);
            throw Object.assign(fail('AUTOMATION_VERIFICATION_UNSUPPORTED',
                `Section${Number.isSafeInteger(order) && order > 0 ? ` ${order}` : ''} uses instructions the isolated verifier cannot reproduce. Use the full case runner for this source.`), { step_id: step.id });
        }
        if (native) operations = native.operations;
        if (!sourceOnly && typeof step.expected_result === 'string' && step.expected_result.trim()
            && !operations.some(operation => operation.name === 'browser_assert')) {
            const order = Number(step.step_order);
            throw Object.assign(fail('AUTOMATION_VERIFICATION_EXPECTED_RESULT_UNCOVERED',
                `Section${Number.isSafeInteger(order) && order > 0 ? ` ${order}` : ''} has an authored expected result that needs an executable assertion before isolated verification.`), { step_id: step.id });
        }
        if (native) {
            for (const key of native.publicParameterKeys) {
                const values = resolver.publicParameterValues;
                const value = values && Object.hasOwn(values, key) ? values[key] : undefined;
                if (typeof value !== 'string' || !value.trim() || value.length > 2_000)
                    throw fail('AUTOMATION_VERIFICATION_DATA_MISSING', 'A public locator or navigation input is unavailable for isolated verification.');
                parameters[key] = value;
            }
            for (const key of native.fixtureTextParameterKeys) {
                if (Object.hasOwn(parameters, key)) continue;
                const values = resolver.publicParameterValues;
                const value = values && Object.hasOwn(values, key) ? values[key] : resolver.resolveVerificationFixtureText?.(key);
                if (typeof value !== 'string' || !value.trim() || value.length > 2_000)
                    throw fail('AUTOMATION_VERIFICATION_DATA_MISSING', 'A reviewed visible record input is unavailable for isolated verification.');
                parameters[key] = value;
            }
            for (const key of native.parameterKeys) {
                if (Object.hasOwn(parameters, key)) continue;
                const value = resolver.resolve('browser_assert', { assertion: 'value', value: `params[${JSON.stringify(key)}]` }).value;
                if (typeof value !== 'string') throw fail('AUTOMATION_VERIFICATION_DATA_MISSING', 'A fixed browser input is unavailable for isolated verification.');
                parameters[key] = value;
            }
        } else if (!sourceOnly) for (const operation of operations) {
            const nameBinding = selectionLocatorNameBinding(operation.arguments.locator) || recordedRoleNameParameter(operation.arguments.locator);
            if (nameBinding) {
                // Exact accessible names are public inputs. Secret, deferred or
                // missing values never become selector authority during replay.
                const publicValues = resolver.publicParameterValues;
                const resolved = publicValues && Object.hasOwn(publicValues, nameBinding.key) ? publicValues[nameBinding.key]
                    : operation.name === 'browser_assert' ? resolver.resolveVerificationFixtureText?.(nameBinding.key) : undefined;
                if (typeof resolved !== 'string' || !resolved.trim() || resolved.length > 2_000)
                    throw fail('AUTOMATION_VERIFICATION_DATA_MISSING', 'A fixed public accessible-name input is unavailable.');
                parameters[nameBinding.key] = resolved;
            }
            const field = operation.name === 'browser_navigate' ? 'url' : operation.name === 'browser_press_key' ? 'key' : 'value', value = operation.arguments[field], key = referenceKey(value);
            if (key) {
                const resolved = resolver.resolve(operation.name, operation.arguments)[field];
                if (typeof resolved !== 'string')
                    throw fail('AUTOMATION_VERIFICATION_DATA_MISSING', 'A fixed browser input is unavailable.');
                parameters[key] = resolved;
            }
            else if(operation.name==='browser_assert'&&['text','text_contains','text_content','text_content_contains','title','title_normalized'].includes(operation.arguments.assertion)){
                for(const part of parameterTemplateParts(value)||[]){
                    if(!part.key)continue;
                    const resolved=resolver.resolve(operation.name,{...operation.arguments,value:parameterReference(part.key)}).value;
                    if(typeof resolved!=='string')throw fail('AUTOMATION_VERIFICATION_DATA_MISSING','A fixed browser assertion input is unavailable.');
                    parameters[part.key]=resolved;
                }
            }
        }
        sections.push({ step_id: step.id, automation_code: step.automation_code, operations, step_type: step.step_type, step_order: step.step_order, group_id: step.group_id, group_kind: step.group_kind, group_name: step.group_name, reusable_group_id: step.reusable_group_id, action: step.action || '', expected_result: step.expected_result || '' });
    }
    if (!sections.some(section => section.operations.some(operation => operation.name === 'browser_assert')))
        throw fail('AUTOMATION_VERIFICATION_UNSUPPORTED', 'Verification requires an executable expected-result assertion.');
    return { sections, parameters };
}
module.exports = { prepareVerificationSections };
