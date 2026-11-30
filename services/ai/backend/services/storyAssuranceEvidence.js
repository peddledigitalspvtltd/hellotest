const { createHash } = require("node:crypto");
const { list, object } = require("@hellotest/platform/backend/src/utils/aiArtifactContext");

const EXCERPT_BUDGET = 12_000;
const STEP_LIMIT = 80;

function projectStoryScenarios(story) {
  const documents = list(story.gherkin_scenarios, 20, 4001);
  const scenarios = [], references = [];
  const assertions = list(story.acceptance_criteria ?? object(story.additional_fields).acceptance_criteria, 100, 2000).map(text => ({ text }));
  let usedBytes = 0, scenarioIndex = 0, budgetExhausted = false;
  for (const [documentIndex, content] of documents.entries()) {
    if (content.length > 4000) { budgetExhausted = true; continue; }
    const bytes = Buffer.byteLength(content, "utf8");
    if (usedBytes + bytes > EXCERPT_BUDGET) budgetExhausted = true;
    if (!budgetExhausted) { usedBytes += bytes; scenarios.push(content); }
    const lines = content.split(/\r?\n/);
    const revision = createHash("sha256").update(content).digest("hex").slice(0, 12);
    const hasScenario = lines.some(line => /^\s*(?:Scenario(?: Outline| Template)?|Example):/i.test(line));
    let title = hasScenario ? "Background" : "Scenario";
    let phase = "", step = 0, block = 0, docString = "";
    for (const [lineIndex, line] of lines.entries()) {
      const fence = /^\s*("""|```)/.exec(line)?.[1];
      if (fence && (!docString || fence === docString)) { docString = docString ? "" : fence; continue; }
      if (docString) continue;
      const section = /^\s*(Scenario(?: Outline| Template)?|Example|Background):\s*(.*)$/i.exec(line);
      if (section) {
        title = section[2] || section[1];
        phase = "";
        step = 0;
        block++;
        scenarioIndex++;
        continue;
      }
      const match = /^\s*(Given|When|Then|And|But|\*)\s+(.+?)\s*$/i.exec(line);
      if (!match) continue;
      const scenario = `scenario:${documentIndex + 1}:${revision}:${block}`;
      const keyword = match[1].toLowerCase();
      if (["given", "when", "then"].includes(keyword)) phase = keyword;
      step++;
      if (phase === "then") assertions.push({ text: match[2] });
      if (!budgetExhausted && references.length < STEP_LIMIT) references.push({
        ref: `${scenario}:step:${step}`, scenario_ref: scenario, scenario_index: Math.max(1, scenarioIndex), document_index: documentIndex + 1,
        scenario_title: title.slice(0, 200), line: lineIndex + 1, keyword, phase, text: match[2]
      });
    }
  }
  return { scenarios, references, assertions, omitted: documents.length - scenarios.length };
}

const stopWords = new Set("a an and are as be been being can check checks by should shall must in is it new after before from of on or to the their for that then when with would user account expected verify verifying confirm confirmation assert assertion step scenario ensure ensuring missing lack absent add include coverage success successful check test currently existing explicitly whether was".split(" "));
const words = value => String(value || "").toLowerCase().match(/[a-z0-9]+/g)?.filter(word => !stopWords.has(word))
  .map(word => word.replace(/(?:ments?|ing|ed|s)$/, "")) || [];
const absence = /\b(?:missing|absent|lacks?|omits?|no explicit|not (?:covered|verified|asserted|confirm(?:ed)?|checks?|asserts?|verify|present)|(?:add|include|introduce)\b.{0,120}\b(?:assertion|expectation|check|then step))\b/i;
const negation = /\b(?:not|never|no longer|cannot|can't|mustn't|without|reject|den(?:y|ied)|prevent|prohibit)\b/i;
const scopeQualifiers = /\b(?:other|different|additional|wrong|duplicate|invalid|unauthorized|default|previous|independently|each|every|all|none|exact|once|only|reload|refresh|reopen|persist\w*|subsequent|again|disabled|expired|revoked|audit|logged)\b/gi;

function contradictedByAssertion(claim, assertions) {
  if (!absence.test(claim)) return false;
  const tokenSet = new Set(words(claim));
  return assertions.some(({ text }) => {
    // Preserve findings that add a new boundary, a negative path, or a
    // different case to a previously asserted behavior.
    const qualifiers = [...String(claim).toLowerCase().matchAll(scopeQualifiers)].map(match => match[0]);
    if (qualifiers.some(qualifier => !String(text).toLowerCase().includes(qualifier))) return false;
    if (negation.test(String(claim).replace(/\bnot\s+(?:covered|verified|asserted|present|confirm(?:ed)?|checks?|asserts?|verify)\b/gi, ""))
      !== negation.test(text)) return false;
    const signature = [...new Set(words(text))];
    return signature.length >= 3 && signature.every(word => tokenSet.has(word));
  });
}

const hasContradictedClaim = (value, assertions) => String(value || "").split(/(?:[.!?;]\s+|\r?\n)/).some(claim => contradictedByAssertion(claim, assertions));

function groundStoryReview(review, projection) {
  const assertions = projection.assertions;
  const contradicts = item => [item.title, item.explanation, item.recommendation].some(value => hasContradictedClaim(value, assertions));
  const insights = review.insights.filter(item => !contradicts(item));
  const dimensions = review.dimensions.filter(item => !contradicts(item));
  const excluded = review.insights.length - insights.length + review.dimensions.length - dimensions.length;
  const summaryContradicted = hasContradictedClaim(review.summary, assertions);
  return {
    ...review, insights, dimensions,
    ...(summaryContradicted ? { summary: "The review was checked against the recorded acceptance scenarios. See the supported findings and evidence below." } : {}),
    limitations: [...review.limitations,
      ...(projection.omitted ? [`Partial scenario evidence. ${projection.omitted} recorded scenario blocks were outside the review budget. Treat their behavior as unknown.`] : []),
      ...(excluded || summaryContradicted ? ["The review excluded proposed gaps that were already asserted in the recorded scenarios."] : [])],
    ...(projection.references.length ? { story_step_references: projection.references } : {})
  };
}

module.exports = { projectStoryScenarios, groundStoryReview };
