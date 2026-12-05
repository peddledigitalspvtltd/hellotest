const { referencedCaseParameters } = require('@hellotest/platform/backend/src/utils/aiGenerationContracts');

const outcomeWords = /[\p{L}\p{N}]+/gu;
const boilerplate = new Set(`the this that when then after before user users system case test as an and their they with from input using use its
  will should must have has page screen result state message shows shown visible view opens open submit submitted action expected
  success successful successfully valid invalid completed completes completion works behaves update updated creates created create
  record records correctly correct application app can one new all only`.split(/\s+/));
const plain = value => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
const specificWords = value => (plain(value).toLowerCase().match(outcomeWords) || []).filter(word =>
  (word.length > 2 || /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(word))
  && !boilerplate.has(word) && !boilerplate.has(word.replace(/s$/, '')));
const businessTerms = value => specificWords(value).map(word => word.replace(/s$/, ''));
const scopes = { criteria: 'AC', scenarios: 'G', specification: 'SPEC', description: 'DESC', title: 'TITLE' };
const explicitState = /\b(?:is|are|be|becomes?|remains?|changes? to)\s+(not\s+|never\s+)?(approved|enabled|disabled|visible|present|created|deleted|saved|authenticated|allowed|denied|rejected|accepted)\b/gi;
const fixtureAvailability = /^(?:I\s+)?(?:verify|confirm|check|ensure|assert)\s+(?:that\s+)?(?:the\s+|an?\s+)?(?:existing|configured|seeded|predefined)\s+(.{1,120}?)\s+(?:is|are)\s+available\s+(?:for selection|to select)[.!]?$/iu;
const expectedFixtureAvailability = /\b(?:existing|configured|seeded|predefined)\s+([^,.;!?]{1,120}?)\s+(?:is|are)\s+available(?:\s+(?:for selection|to (?:select|choose|pick)))?(?=$|[.,;!?](?:\s|$)|\s+(?:when|after|once|during|and)\b)/giu;
const openSelectionSurface = /\b(?:open(?:s)?|show(?:s)?|launch(?:es)?|expand(?:s)?)\b.{0,100}\b(?:dialog|modal|drawer|form|dropdown|listbox|menu)\b/iu;
const selectionSurfaceOpened = /\b(?:dialog|modal|drawer|form|dropdown|listbox|menu)\b.{0,40}\b(?:opens?|appears?|is displayed|is shown|becomes visible)\b/iu;
const selectOption = /^(?:I\s+)?(?:select|choose|pick)\s+/iu;
const matchablePhrase = value => ` ${(plain(value).toLowerCase().match(outcomeWords) || []).join(' ')} `;

function prematureFixtureCheck(steps) {
  // Require a later open and selection of the same fixture before rejecting
  // an unscoped availability check. A visibility assertion can be the outcome.
  for (const [index, step] of steps.entries()) {
    const fixture = plain(step?.action).match(fixtureAvailability)?.[1];
    const checks = [...plain(step?.expected_result).matchAll(expectedFixtureAvailability)]
      .map(match => ({ field: 'expected_result', fixture: match[1], clause: match[0] }));
    if (fixture) checks.unshift({ field: 'action', fixture });
    if (!checks.length) continue;
    const next = steps.slice(index + 1);
    const premature = checks.find(check => {
      const phrase = matchablePhrase(check.fixture);
      if (phrase.trim().length === 0) return false;
      const selection = next.findIndex(candidate => {
        const action = plain(candidate?.action);
        return selectOption.test(action) && matchablePhrase(action).includes(phrase);
      });
      return selection > 0 && next.slice(0, selection).some(candidate => openSelectionSurface.test(plain(candidate?.action))
        || selectionSurfaceOpened.test(plain(candidate?.expected_result)));
    });
    if (premature) return { index, ...premature };
  }
}

function moveTrailingFixturePrecondition(draft) {
  if (!Array.isArray(draft?.steps) || typeof draft.description !== 'string') return draft;
  const check = prematureFixtureCheck(draft.steps);
  if (check?.field !== 'expected_result') return draft;
  const criterion = plain(draft.story_outcome?.source_excerpt);
  if ([...criterion.matchAll(expectedFixtureAvailability)].some(match => matchablePhrase(match[1]) === matchablePhrase(check.fixture))) return draft;
  const step = draft.steps[check.index];
  const text = plain(step.expected_result).replace(/[.!?]$/, '');
  if (!text.endsWith(check.clause)) return draft;
  const previous = text.slice(0, -check.clause.length);
  const arrival = previous.replace(/(?:,?\s+and\s+|[,;]\s*)(?:the\s+|an?\s+)?$/i, '').trim();
  if (arrival === previous.trim() || !/\b(?:opens?|is (?:displayed|shown|visible|open)|loads?)\b/i.test(arrival)) return draft;
  const description = `${draft.description.trim()}\n\nFixture prerequisite · The ${check.clause}.`.trim();
  return { ...draft, description, steps: draft.steps.map((item, index) => index === check.index ? { ...item, expected_result: arrival } : item) };
}

function contradictsExplicitOutcome(source, expected) {
  const observed = [...plain(expected).matchAll(explicitState)].map(match => [match[2].toLowerCase(), Boolean(match[1])]);
  return [...plain(source).matchAll(explicitState)].some(match => {
    const state = match[2].toLowerCase(), negated = Boolean(match[1]);
    const assertions = observed.filter(([name]) => name === state);
    return assertions.length > 0 && assertions.every(([, assertionNegated]) => assertionNegated !== negated);
  });
}

function observableOutcomeParameters(excerpt) {
  const then = [...excerpt.matchAll(/\bthen\s+/gi)].at(-1);
  const observation = then || /\b(?:shows?|displays?|lists?|contains?|matches?|equals?|reveals?)\s+/i.exec(excerpt);
  return observation ? referencedCaseParameters(excerpt.slice(observation.index + observation[0].length)) : [];
}

function createSprintCaseJourney(story, maxCases, mode, inputCatalog) {
  const evidence = [
    ...story.acceptance_criteria.map((excerpt, index) => ({ ref: `${scopes.criteria}${index + 1}`, excerpt })),
    ...story.gherkin_scenarios.map((excerpt, index) => ({ ref: `${scopes.scenarios}${index + 1}`, excerpt }))
  ];
  if (!evidence.length) {
    for (const key of ['specification', 'description', 'title']) {
      const excerpt = story[key === 'specification' ? 'specification_content' : key];
      if (plain(excerpt)) evidence.push({ ref: scopes[key], excerpt });
    }
  }
  const evidenceByRef = new Map(evidence.map(({ ref, excerpt }) => [ref, plain(excerpt)]));
  const schema = {
    type: 'object', required: ['evidence_ref', 'source_excerpt'],
    description: 'Trace the final observable expected result back to a short exact excerpt of the selected Story outcome. Use the same named business entity and outcome in the expected result.',
    properties: { evidence_ref: { type: 'string', enum: evidence.map(item => item.ref) },
      source_excerpt: { type: 'string', minLength: 3, maxLength: 350 } }
  };
  const prompt = {
    selected_story: story.ref,
    evidence,
    objective: 'Build the named Story journey from its required setup through its final business assertion. With a limit of one, choose the primary documented success outcome unless explicit coverage asks for another outcome in this Story.',
    contract: 'Return the selected Story in requirement_refs. Attach story_outcome to each case. Use its exact evidence reference and excerpt for the final expected result or Then. Preserve named behaviors and observable values. In executable expectations that identify entered or returned data, repeat the same exact scoped references used to supply those values. For example, use "Selected user shows @t.user_name and @t.user_email" when the case enters those fields, while retaining the exact Story quote in story_outcome. Keep prerequisites and intermediate checks in the same journey. A generic result such as "operation succeeds" does not establish the business outcome.',
    ...(inputCatalog ? { configured_input_references: inputCatalog,
      input_catalog_contract: 'This catalog lists configured parameter names and binding types as data. Reuse an exact scoped reference when it supplies the input required by the Story. Never infer a required field, account, or permission merely from a configured name. Preserve the Story’s explicit references. For additional ordinary inputs declare a new @t reference for the Test Data stage.' } : {})
  };
  const stepGuidance = 'Follow the Story’s actual action order from initial setup to the final business outcome. Put already-established fixtures and starting conditions in the case description or Gherkin Given. Include executable setup steps for required actions such as signing in. Open the relevant page, dialog, or selection control before checking its contents. Limit a navigation step’s expected result to the destination and the state observable on arrival. Place checks for controls and options revealed by later actions in those later steps. When the Story supplies an existing choice, select it after the control opens and assert the selected value in that step. Add a separate fixture-availability check only when the Story specifically asks to verify availability. Group adjacent independent text entries on the same stable form into one form-completion step, naming each field and its exact value or reference. Keep navigation, controls that change the form, and submitting as separate steps. Verify the business state after each action. Leave loading, attachment, focus, visibility and enabled waits for the next interaction to the test runtime unless the Story requires that state as product behavior.';
  const normalize = payload => {
    if (mode !== 'structured') return payload;
    const collection = Array.isArray(payload?.testCases) ? 'testCases' : Array.isArray(payload?.test_cases) ? 'test_cases' : null;
    if (!collection || payload[collection].length > maxCases) return payload;
    return { ...payload, [collection]: payload[collection].map(moveTrailingFixturePrecondition) };
  };
  const validate = async payload => {
    const cases = payload?.testCases || payload?.test_cases;
    const issues = [];
    if (!Array.isArray(cases) || !cases.length || cases.length > maxCases) {
      issues.push({ path: 'testCases', field: 'testCases', issue: 'within_requested_case_limit' });
    }
    const boundedCases = Array.isArray(cases) ? cases.slice(0, maxCases) : [];
    const journeys = new Set();
    for (const [index, item] of boundedCases.entries()) {
      const base = `testCases[${index}]`;
      const add = (field, issue) => issues.push({ path: `${base}.${field}`, field, issue });
      if (!Array.isArray(item?.requirement_refs) || item.requirement_refs.length !== 1 || item.requirement_refs[0] !== story.ref) {
        add('requirement_refs', 'name_the_selected_story_reference');
      }
      const quote = plain(item?.story_outcome?.source_excerpt);
      const source = evidenceByRef.get(item?.story_outcome?.evidence_ref);
      if (!source || quote.length < 3 || quote.length > 350 || !source.includes(quote)) {
        add('story_outcome', 'cite_an_exact_selected_story_excerpt');
        continue;
      }
      const { expected, actions, orderedSteps = [] } = mode === 'gherkin' ? await finalGherkinOutcome(item.gherkin_document) : finalStructuredOutcome(item.steps);
      const outcomeTerms = new Set(businessTerms(expected));
      const actionTerms = new Set(businessTerms(actions));
      // Exact evidence and shared business terms give bounded evidence checks.
      // The Case Assurance node still assesses the substance of the proposed journey.
      const anchor = businessTerms(quote);
      const field = mode === 'gherkin' ? 'gherkin_document' : 'steps';
      if (!anchor.some(word => outcomeTerms.has(word))) add(field, 'finish_with_an_observable_outcome_using_the_cited_business_terms');
      if (![...businessTerms(story.title), ...anchor].some(word => actionTerms.has(word))) add(field, 'perform_the_selected_story_actions_before_the_final_assertion');
      if (contradictsExplicitOutcome(quote, expected)) add(field, 'preserve_the_cited_state_and_its_negation');
      const actualOutcomeParameters = new Set(referencedCaseParameters(expected));
      const missing = [...new Set(observableOutcomeParameters(quote))].filter(parameter => !actualOutcomeParameters.has(parameter));
      if (missing.length) add(field, `preserve_cited_result_parameters: ${missing.join(', ')}`);
      if (plain(actions) && plain(expected)) {
        const journey = JSON.stringify([plain(actions).toLowerCase(), plain(expected).toLowerCase()]);
        if (journeys.has(journey)) add(field, 'cover_a_distinct_story_journey');
        journeys.add(journey);
      }
      const premature = prematureFixtureCheck(orderedSteps);
      if (premature) add(mode === 'gherkin' ? field : `steps[${premature.index}].${premature.field}`, 'open_the_selection_control_before_its_option_check_or_record_the_existing_fixture_as_setup');
    }
    if (issues.length) throw Object.assign(new Error('The Test Case needs a correctly ordered journey and a final business outcome grounded in the selected Story.'),
      { statusCode: 502, code: 'AI_NATIVE_CONTRACT_INVALID', validation_errors: issues.slice(0, 12) });
  };
  const systemGuidance = 'For this Sprint Story journey, the Test Data workflow stage owns generated values. Preserve exact data and existing references supplied by the Story. Declare each new ordinary input as @t.name with its raw name and the exact [Required: Test Data] placeholder in parameter_values. The selected Test Environment supplies @r.username and @r.password when the Story establishes a login prerequisite and supplies no other scoped login binding. Keep the final scenario outcome tied to the selected Story evidence in story_outcome.';
  const retrievalQuery = [story.title, story.description, ...story.acceptance_criteria].filter(Boolean).join('\n');
  return { schema, prompt, stepGuidance, normalize, validate, systemGuidance, retrievalQuery };
}

function finalStructuredOutcome(steps) {
  if (!Array.isArray(steps) || !steps.length) return {};
  const actions = [];
  for (const step of steps) {
    if (step?.phase === 'precondition') {
      if (actions.length) return {};
    } else actions.push(step?.action);
  }
  return { actions: actions.join(' '), expected: actions.length ? steps.at(-1)?.expected_result : '', orderedSteps: steps };
}

async function finalGherkinOutcome(document) {
  if (typeof document !== 'string') return {};
  const { parseSharedStepGherkin, splitGherkinDocument } = await import('@hellotest/testing/shared/gherkin');
  const { scenarios } = splitGherkinDocument(document);
  if (scenarios.length !== 1) return {};
  const steps = parseSharedStepGherkin(scenarios[0].scenario);
  const lastAction = steps.findLastIndex(step => step.keyword === 'When' || step.keyword === 'Given');
  const finalThen = steps.findIndex((step, index) => index > lastAction && step.keyword === 'Then');
  if (lastAction < 0 || finalThen < 0) return {};
  const actions = steps.slice(0, finalThen).filter(step => step.keyword !== 'Given' && step.keyword !== 'Then');
  let expected = false;
  const orderedSteps = steps.map(step => {
    if (step.keyword === 'Then') expected = true;
    else if (step.keyword === 'Given' || step.keyword === 'When') expected = false;
    return expected ? { expected_result: step.text } : { action: step.text };
  });
  return { actions: actions.map(step => step.text).join(' '), expected: steps.slice(finalThen).map(step => step.text).join(' '), orderedSteps };
}

module.exports = { createSprintCaseJourney };

