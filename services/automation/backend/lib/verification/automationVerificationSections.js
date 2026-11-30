const { isDeepStrictEqual } = require('node:util');
const { parse } = require('acorn');
const { deriveProgramTools } = require("../build/automationProgramTools");
const { compileRecordedProgram, recordedRoleNameParameter } = require("../browser/automationRecordedProgram");
const { referenceKey,parameterReference } = require("../parameters/automationBrowserParameters");
const {parameterTemplateParts}=require("../parameters/automationParameterTemplates");
const { normalizeLegacyFieldValidationSyntax } = require("../build/automationFieldValidity");
const { selectionLocatorNameBinding } = require("../build/automationOptionParameterBinding");
const { verificationFailure: fail } = require("./automationVerificationContract");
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
        const operations = deriveProgramTools({ payload: { steps: [{ step_id: step.id, automation_code: step.automation_code }] }, execution: { required: true, step_id: step.id } });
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
        if (!compiled)
            throw fail('AUTOMATION_VERIFICATION_UNSUPPORTED', 'The saved instructions are outside the closed, faithfully replayable Playwright contract.');
        const sourceSyntax = ast(step.automation_code);
        // A retained-requirement read may recognize the one exact older field
        // reader. The isolated verifier still requires exact current source by
        // default; this compatibility path never executes or rewrites saved code.
        const comparableSource = allowLegacyFieldValidationRequirements ? normalizeLegacyFieldValidationSyntax(sourceSyntax) : sourceSyntax;
        // Both shipped compiler layouts are exact contracts. Accept the previous
        // inline layout without rewriting saved code; new sections share repeated
        // locator queries and fixed validation readers. Arbitrary helper/alias
        // layouts still fail this complete-program AST comparison.
        const inline = compileRecordedProgram(operations, { layout: 'inline' });
        if (!isDeepStrictEqual(comparableSource, ast(compiled.source)) && (!inline || !isDeepStrictEqual(comparableSource, ast(inline.source))))
            throw fail('AUTOMATION_VERIFICATION_UNSUPPORTED', 'The saved instructions are outside the closed, faithfully replayable Playwright contract.');
        if (!sourceOnly && typeof step.expected_result === 'string' && step.expected_result.trim()
            && !operations.some(operation => operation.name === 'browser_assert')) {
            const order = Number(step.step_order);
            throw Object.assign(fail('AUTOMATION_VERIFICATION_EXPECTED_RESULT_UNCOVERED',
                `Section${Number.isSafeInteger(order) && order > 0 ? ` ${order}` : ''} has an authored expected result that needs an executable assertion before isolated verification.`), { step_id: step.id });
        }
        // Retained-contract inspection proves syntax only, without reading or
        // materializing data. Execution callers always use the strict default.
        if (!sourceOnly) for (const operation of operations) {
            const nameBinding = selectionLocatorNameBinding(operation.arguments.locator) || recordedRoleNameParameter(operation.arguments.locator);
            if (nameBinding) {
                // Exact accessible names are public inputs. Secret, deferred or
                // missing values never become selector authority during replay.
                const publicValues = resolver.publicParameterValues;
                const resolved = publicValues && Object.hasOwn(publicValues, nameBinding.key) ? publicValues[nameBinding.key] : undefined;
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
