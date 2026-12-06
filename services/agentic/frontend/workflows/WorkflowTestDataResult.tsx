import { isPreparedCaseData, type SprintTestData } from './sprintDraftResults';
import { WorkflowDataView } from './WorkflowDataView';

const sourceLabels: Record<string, string> = {
  case: 'Authored case value', case_template: 'Authored runtime generator', case_ai_template: 'Authored AI data request', prior_step_capture: 'Captured by an earlier step',
  automation_node: 'Configured automation input', test_environment: 'Linked Test Environment', test_data_set: 'Selected Test Data Set', llm: 'Generated sample',
  deterministic_fallback: 'Fallback sample', case_instruction: 'Explicit blank in the authored action'
};
const missingLabels: Record<string, string> = {
  dataset_binding_missing: 'The selected Test Data Set needs one matching binding populated in every row.',
  dataset_ai_intent_conflict: 'Choose the authored AI value or the matching Test Data Set column.',
  ai_data_generation_required: 'Use the test data utility to generate and review the authored AI data request.',
  reviewed_fixture_required: 'Supply a reviewed fixture or protected value.',
  protected_environment_binding_missing: 'Configure this protected input in the linked Test Environment.',
  runtime_binding_missing: 'Supply this runtime input in the linked Test Environment, Test Data Set, or configured automation data.',
  reviewed_input_required: 'Supply the case value or a reviewed Test Data Set binding.',
  reviewed_expectation_required: 'Supply the authored value that the assertion should check.',
  synthetic_input_requires_review: 'Review the authored case before assigning a value.',
  synthetic_input_unavailable: 'Supply a case value or select a Test Data Set.',
  synthetic_permission_required: 'Supply a dataset value or use an account with AI test data access.'
};
const sectionLabel = (orders?: number[]) => orders?.length ? ` · ${orders.length === 1 ? 'Step' : 'Steps'} ${orders.join(', ')}` : '';

const fallbackReasons: Record<string, string> = {
  rejected: 'The generated value did not pass the field checks, so a realistic fallback was used.',
  earlier: 'The model was unavailable earlier in this case, so a realistic fallback was used.',
  budget: 'The case model-call budget was reached, so a realistic fallback was used.'
};
const fallbackText = (reason: string) => /budget/i.test(reason) ? fallbackReasons.budget : /unavailable earlier/i.test(reason) ? fallbackReasons.earlier : fallbackReasons.rejected;

export function WorkflowTestDataDetails({data}: {data: SprintTestData}) {
  const sources = Object.entries(data.parameter_sources || {});
  const values = data.parameter_values || {};
  const fallbacks = new Map((data.deterministic_fallbacks || []).map(item => [item.parameter, item.reason]));
  const names = [...new Set([...sources.map(([name]) => name), ...Object.keys(values)])];
  const listed = new Set(names);
  return <>
    {(data.failure?.message || data.message) && <p>{data.failure?.message || data.message}</p>}
    {!data.message && !sources.length && Number(data.existing_parameter_count) > 0 && data.model_calls_attempted === 0
      && <p>Using {data.existing_parameter_count} existing case parameters.</p>}
    {data.dataset_selection && <p>{data.dataset_selection === 'manual_case' ? 'Selected by the Test Case' : 'Selected on this workflow node'}
      {typeof data.dataset_row_count === 'number' && ` · ${data.dataset_row_count} ${data.dataset_row_count === 1 ? 'row' : 'rows'}`}</p>}
    {data.referenced_parameter_count === 0 && <p>The case has no scoped parameter references.</p>}
    {names.length > 0 && <table className="studio-sprint-inputs" aria-label="Prepared inputs">
      <thead><tr><th scope="col">Input</th><th scope="col">Value</th><th scope="col">Source</th></tr></thead>
      <tbody>{names.map(name => {
        const entry = data.parameter_sources?.[name];
        const orders = sectionLabel(data.parameter_step_orders?.[name]).replace(/^ · /, '');
        return <tr key={name}>
          <th scope="row"><code>{name}</code>{orders && <small>{orders}</small>}</th>
          <td>{name in values ? (values[name] === '' ? <em>empty</em> : <code>{values[name]}</code>) : <em>not prepared</em>}</td>
          <td>{entry ? sourceLabels[entry.source] || entry.source : 'Prepared'}{fallbacks.has(name) && <small>{fallbackText(fallbacks.get(name) || '')}</small>}</td>
        </tr>;
      })}</tbody>
    </table>}
    {data.missing_parameter_details?.length ? <ul aria-label="Data required">{data.missing_parameter_details.map(item => <li key={item.parameter}>
      <code>{item.parameter}</code> · {missingLabels[item.reason] || 'Review this required parameter.'}{sectionLabel(item.step_orders)}
    </li>)}</ul> : data.missing_parameters?.length ? <p>Needs input · {data.missing_parameters.join(', ')}</p> : null}
    {data.deferred_runtime_parameters?.length ? <p>Deferred to execution settings · {data.deferred_runtime_parameters.join(', ')}</p> : null}
    {Object.keys(values).some(name => !listed.has(name)) && <details>
      <summary>Raw prepared JSON</summary>
      <WorkflowDataView value={values} defaultMode="json" jsonLabel="Prepared case data JSON" copyJsonLabel="Copy prepared data JSON" />
    </details>}
  </>;
}

export function WorkflowTestDataResult({value}: {value: unknown}) {
  if (!Array.isArray(value)) return null;
  return <>{value.flatMap((row, rowIndex) => {
    const result = row?.test_data;
    const entries = isPreparedCaseData(result) ? [[row.client_id || 'case', result] as const]
      : result && typeof result === 'object' ? Object.entries(result).filter((entry): entry is [string, SprintTestData] => isPreparedCaseData(entry[1])) : [];
    return entries.map(([key, data], index) => <section key={`${rowIndex}:${key}`} className="studio-sprint-stage">
      <h4>{row.title || (entries.length === 1 && row.story?.title) || `Test Case ${index + 1}`}</h4>
      <p role="status">{data.status === 'ready' ? 'Data prepared' : 'Data needs input'} · {data.source === 'dataset' ? data.test_data_set_name || 'Selected Test Data Set' : data.source === 'manual_case' ? 'Authored case inputs' : 'Case data and synthetic samples'}</p>
      <WorkflowTestDataDetails data={data} />
    </section>);
  })}</>;
}
