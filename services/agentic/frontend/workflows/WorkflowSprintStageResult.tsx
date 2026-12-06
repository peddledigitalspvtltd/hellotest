import type { AgenticWorkflowFailureDetails, AiArtifactAssuranceAnalysis, AiArtifactAssuranceReview } from '@hellotest/platform/frontend/src/types';
import type { SprintDraft } from './sprintDraftResults';
import { WorkflowFailureDetails } from './WorkflowFailureDetails';
import './WorkflowSprintStageResult.css';

type Story = { story_id?: string; title?: string; display_id?: string };
type Assessment = {
  title?: string; case_index?: number; assurance_review?: AiArtifactAssuranceReview; analysis?: AiArtifactAssuranceAnalysis;
  verification?: { status?: string }; failure?: AgenticWorkflowFailureDetails;
};
type StoryRow = {
  story_id?: string; story?: Story; title?: string; cases?: SprintDraft[]; story_assurance?: Assessment;
  test_case_generation?: { failure?: AgenticWorkflowFailureDetails };
  case_assurance?: Assessment | Array<Assessment | null>;
  case_assurance_failures?: Array<AgenticWorkflowFailureDetails & { case_index: number }>;
};
export type SprintStage = 'sprint-stories' | 'story-assurance' | 'test-case-generation' | 'test-case-assurance';

export function recordedSprintSubject(result: Record<string, unknown>) {
  const rows = (result.output as { data?: unknown } | undefined)?.data;
  if (!Array.isArray(rows) || rows.length !== 1) return undefined;
  const row = rows[0] as StoryRow | null | undefined;
  return (typeof row?.title === 'string' && row.title) || (typeof row?.story?.title === 'string' && row.story.title) || undefined;
}

/** "- Objective: … - Scope: …" arrives as one run-in paragraph; show each labelled part on its own line. */
export function describeCase(description?: string) {
  const text = String(description || '').trim();
  if (!text) return [];
  const parts = text.split(/(?:^|\s)-\s+(?=[A-Z][A-Za-z ]{2,30}:\s)/).map(part => part.trim()).filter(Boolean);
  const labelled = parts.map(part => /^([A-Z][A-Za-z ]{2,30}):\s+([\s\S]+)$/.exec(part)).filter((match): match is RegExpExecArray => Boolean(match));
  return labelled.length >= 2 && labelled.length === parts.length ? labelled.map(match => ({ label: match[1], text: match[2].trim() })) : [{ label: '', text }];
}

export function WorkflowManualCaseJourney({ draft }: { draft: SprintDraft }) {
  const brief = describeCase(draft.description);
  return <div className="studio-sprint-journey">
    {brief.length === 1 && !brief[0].label ? <p>{brief[0].text}</p> : brief.length > 0 && <dl className="studio-sprint-brief" aria-label="About this Test Case">
      {brief.map(item => <div key={item.label}><dt>{item.label}</dt><dd>{item.text}</dd></div>)}
    </dl>}
    {draft.gherkin_document ? <pre aria-label="Test scenario">{draft.gherkin_document}</pre> : draft.steps?.length ? <ol aria-label="Test Case steps">
      {draft.steps.map((step, index) => <li key={index}>
        <strong>{String(step.action || '')}</strong>
        {step.expected_result != null && step.expected_result !== '' && <p><span>Expected result</span> {String(step.expected_result)}</p>}
      </li>)}
    </ol> : null}
    {draft.story_outcome?.source_excerpt && <figure>
      <figcaption>Story evidence for the final result</figcaption>
      <blockquote>{draft.story_outcome.source_excerpt}</blockquote>
    </figure>}
  </div>;
}

const readinessLabels = { ready: 'Ready for generation', needs_input: 'Needs input', unknown: 'Readiness still open', not_applicable: 'Another verification method required' };

function AssuranceResult({ review }: { review: Assessment }) {
  const report = review.assurance_review;
  const readiness = report?.automation_readiness;
  const findings = report?.insights ?? review.analysis?.insights ?? [];
  const needsReview = Boolean(review.failure) || review.verification?.status === 'needs_input';
  const summary = review.failure?.message || report?.summary || review.analysis?.summary;
  return <>
    <p className="studio-caption">{needsReview ? 'Assurance needs review' : 'Assessed'}
      {!needsReview && review.analysis && ` · ${review.analysis.overall_score}/100 ${review.analysis.score_label}`}</p>
    {summary && <p>{summary}</p>}
    {review.failure && <WorkflowFailureDetails value={review.failure} />}
    {readiness && <div className="studio-sprint-readiness">
      <strong>Automation readiness · {readinessLabels[readiness.status]}</strong>
      {readiness.summary !== summary && <p>{readiness.summary}</p>}
      {Boolean(readiness.missing_context?.length) && <ul aria-label="Required automation context">{readiness.missing_context.map((item, index) => <li key={index}>{item.reason}
        {item.step_refs?.length > 0 && <small>{item.step_refs.join(', ')}</small>}
      </li>)}</ul>}
    </div>}
    {findings.length > 0 && <details>
      <summary>{findings.length} assurance {findings.length === 1 ? 'finding' : 'findings'}</summary>
      <ul aria-label="Assurance findings">{findings.map((item, index) => <li key={`${item.id}:${index}`}><strong>{item.title}</strong>
        {item.explanation && <p>{item.explanation}</p>}
        {item.recommendation && item.recommendation !== item.explanation && <p>{item.recommendation}</p>}
      </li>)}</ul>
    </details>}
  </>;
}

export function WorkflowSprintStageResult({ stage, value }: { stage: SprintStage; value: unknown }) {
  if (stage === 'sprint-stories') {
    const stories = (value as { items?: Story[] } | null)?.items;
    if (!Array.isArray(stories)) return null;
    return <section className="studio-sprint-stage" aria-label="Selected Sprint Stories">
      <p role="status">{stories.length} {stories.length === 1 ? 'Story' : 'Stories'} selected</p>
      {stories.length > 0 ? <ul>{stories.map((story, index) => <li key={story.story_id || index}>
        {story.display_id && <small>{story.display_id} · </small>}<strong>{story.title || 'Untitled Story'}</strong>
      </li>)}</ul> : <p>This Sprint has no Stories.</p>}
    </section>;
  }
  if (!Array.isArray(value)) return null;
  return <div className="studio-sprint-stage">{(value as StoryRow[]).map((row, rowIndex) => {
    const heading = row.story?.title || 'Story';
    if (stage === 'story-assurance') return row.story_assurance && <section key={`${row.story_id}:${rowIndex}`}>
      <h4>{heading}</h4><AssuranceResult review={row.story_assurance}/>
    </section>;
    if (stage === 'test-case-generation') {
      const cases = row.cases || [];
      const failure = row.test_case_generation?.failure;
      return <section key={`${row.story_id}:${rowIndex}`}>
        <h4>{heading}</h4>
        <p role="status">{cases.length} {cases.length === 1 ? 'Test Case' : 'Test Cases'} generated</p>
        {failure?.message && <p>{failure.message}</p>}
        {failure && <WorkflowFailureDetails value={failure}/>}
        {cases.map((draft, index) => cases.length === 1
          ? <article key={draft.client_id || index}><h5>{draft.title}</h5><WorkflowManualCaseJourney draft={draft}/></article>
          : <details key={draft.client_id || index}><summary>{draft.title}</summary><WorkflowManualCaseJourney draft={draft}/></details>)}
      </section>;
    }
    const reviews = Array.isArray(row.case_assurance) ? row.case_assurance : row.case_assurance ? [row.case_assurance] : [];
    const entries = new Map<number, Assessment>();
    reviews.forEach((review, index) => { if (review) entries.set(review.case_index ?? index, review); });
    row.case_assurance_failures?.forEach(failure => entries.set(failure.case_index, { ...entries.get(failure.case_index), failure }));
    return Array.from(entries, ([index, review]) => <section key={`${row.story_id}:${rowIndex}:${index}`}>
      <h4>{row.title || review.title || row.cases?.[index]?.title || `Test Case ${index + 1}`}</h4>
      {row.story?.title && <small>{row.story.title}</small>}
      <AssuranceResult review={review}/>
    </section>);
  })}</div>;
}
