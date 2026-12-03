import './TestCaseAiStudioModal.css';
import { RichTextContent } from '@hellotest/platform/frontend/src/platform/components/RichTextEditor';

export function AiTestCaseDraftFields({ section, title, description, priority, testCaseType, typeOptions = [], editing, disabled, onChange }: {
  section: 'title' | 'fields'; title: string; description?: string | null; priority: number;
  testCaseType?: string; typeOptions?: Array<{ value: string; label: string }>;
  editing: boolean; disabled?: boolean; onChange: (patch: { title?: string; description?: string; priority?: number; test_case_type?:string }) => void;
}) {
  if (section === 'title') {
    return editing ? (
      <label className="ai-test-case-draft-title-field">
        Test case title
        <input disabled={disabled} maxLength={255} value={title} onChange={event => onChange({ title: event.target.value })} />
      </label>
    ) : <h3>{title}</h3>;
  }

  const configuredType = typeOptions.find(option => option.value === testCaseType);
  if (!editing) {
    return <>
      <RichTextContent className="ai-test-generator-draft-description" value={description} />
      {testCaseType ? <small>Test Case type: {configuredType?.label || testCaseType}</small> : null}
    </>;
  }

  return (
    <div className="ai-test-generator-draft-fields">
      <label>
        Description
        <textarea disabled={disabled} data-ai-auto-size rows={2} value={description || ''} onChange={event => onChange({ description: event.target.value })} />
      </label>
      <label>
        Priority
        <select disabled={disabled} value={priority} onChange={event => onChange({ priority: Number(event.target.value) })}>
          {[1, 2, 3, 4, 5].map(value => <option key={value} value={value}>P{value}</option>)}
        </select>
      </label>
      <label>
        Test Case type
        <select disabled={disabled || !typeOptions.length} value={testCaseType || ''} onChange={event => onChange({ test_case_type: event.target.value })}>
          {testCaseType && !configuredType ? <option value={testCaseType}>{testCaseType}</option> : null}
          {!testCaseType ? <option value="">Select a type</option> : null}
          {typeOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
      </label>
    </div>
  );
}
