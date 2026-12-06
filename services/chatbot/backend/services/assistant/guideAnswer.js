"use strict";

// A product how-to question that one built-in guide clearly answers is answered with that guide's own steps, quoted verbatim.
// The model would only paraphrase a procedure that is already written as numbered steps with exact control names, and a
// paraphrase can merge steps or invent a label. Verbatim claims are grounded by construction and cost no model call.
// An ambiguous match (two guides about as relevant as each other) still goes to the model, which can combine them.

const GUIDE_CHUNK = /^product-help-(how-to-[a-z0-9-]+)-/;
const MIN_RELEVANCE = 0.85;
const MIN_LEAD = 0.2;

const relevance = hit => Number(hit.lexical_rank ?? hit.relevance ?? hit.score ?? 0);
const guideOf = hit => GUIDE_CHUNK.exec(String(hit?.chunk_id || hit?.id || ""))?.[1] || null;

/** Lines of a catalogue guide: where, prerequisite, numbered steps, result. */
function parseGuide(content) {
  const lines = String(content || "").split("\n").map(line => line.trim()).filter(Boolean);
  const steps = lines.filter(line => /^\d+\.\s+/.test(line)).map(line => line.replace(/^\d+\.\s+/, ""));
  const pick = prefix => lines.find(line => line.startsWith(prefix))?.slice(prefix.length).trim() || "";
  return { where: pick("Where:"), prerequisite: pick("Before you start:"), steps, result: pick("Result:") };
}

// A question about what must exist first, or what is needed, is about the prerequisite, not the whole procedure.
const PREREQUISITE_QUESTION = /\b(?:before|prerequisites?|pre-?requisites?|what (?:do|does) (?:i|it|we) need|requirements? for|required)\b/i;

// One guide is one procedure. A question that asks for two different actions ("create a run and report a defect") spans guides
// the retrieval may not have both returned, so quoting one would silently drop half of it; the model combines them instead.
const ACTION_VERB = /\b(create|add|give|grant|report|log|raise|assign|link|plan|put|build|generate|invite|attach|edit|delete|remove|import|export|schedule|approve|run)\b/gi;
const distinctActions = question => new Set((String(question).match(ACTION_VERB) || []).map(verb => verb.toLowerCase()));

function guideAnswer(hits, route, question = "") {
  if (route?.query_category !== "tool_help" || PREREQUISITE_QUESTION.test(String(question)) || distinctActions(question).size > 1) return null;
  const guides = (hits || []).filter(hit => guideOf(hit) && hit.citation?.id).sort((a, b) => relevance(b) - relevance(a));
  const [top, next] = guides;
  if (!top || relevance(top) < MIN_RELEVANCE || next && relevance(top) - relevance(next) < MIN_LEAD) return null;
  const plain = text => text.replace(/\*\*/g, "");
  const parsed = parseGuide(top.content);
  const steps = parsed.steps.map(plain), prerequisite = plain(parsed.prerequisite), result = plain(parsed.result);
  if (steps.length < 3) return null;
  const id = top.citation.id;
  const claims = [...steps, ...(prerequisite ? [`Before you start: ${prerequisite}`] : []), ...(result ? [`Result: ${result}`] : [])];
  const supported = claims.map(statement => ({ statement, citation_ids: [id] }));
  return {
    content: steps.map((step, index) => `${index + 1}. ${step} [${id}]`).join("\n"),
    status: "answered", citations: [top.citation],
    answer_structure: {
      summary: steps[0], findings: [], recommendations: [], evidence_gaps: [], supported_claims: supported,
      // The numbered list is exactly the steps. A prerequisite and the expected result stay as plain statements around it.
      presentation: { recommended_type: "BULLET_LIST", structured_payload: { ordered: true, items: steps.map(text => ({ text, evidence_ids: [id] })) } }
    },
    safety: { verbatim_guide_answer: true, model_synthesis_completed: false }
  };
}

module.exports = { guideAnswer, parseGuide, guideOf };
