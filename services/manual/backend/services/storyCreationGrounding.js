const rankStoryKnowledge = (knowledge, context, limit = 8) => {
  const stopWords = new Set(["about", "after", "before", "could", "from", "have", "into", "only", "should", "story", "their", "there", "these", "they", "this", "that", "want", "when", "where", "which", "with", "would"]);
  const tokens = [...new Set(String(context || "").toLowerCase().match(/[a-z0-9]{4,}/g) || [])]
    .filter((token) => !stopWords.has(token))
    .slice(0, 48);
  if (!tokens.length) return [];
  return (Array.isArray(knowledge) ? knowledge : [])
    .map((item, index) => {
      const haystack = `${item.title || ""} ${item.description || ""} ${item.content || ""}`.toLowerCase();
      const score = tokens.reduce((total, token) => total + (haystack.includes(token) ? 1 : 0), 0);
      return { item, index, score };
    })
    .filter(({ score }) => score > 0)
    .sort((left, right) => right.score - left.score || left.index - right.index)
    .slice(0, limit)
    .map(({ item }) => item);
};

const productHelpTopics = [/\bhellotest\b/i, /\bworkspace navigation\b/i, /\b(?:knowledge and )?context graphs?\b/i];
const requestedStoryBrief = value => String(value || "").split(/\bHelloTest smart context pack\b/i, 1)[0];
const introducesProductHelpTopic = (value, brief) => productHelpTopics.some(topic => topic.test(value) && !topic.test(brief));

const relevantCreationKnowledge = (knowledge, brief) => rankStoryKnowledge((Array.isArray(knowledge) ? knowledge : []).filter(item => {
  if (item.metadata?.citation?.source_kind === "product_help" || item.source_kind === "product_help") return /\bhellotest\b/i.test(brief);
  return !introducesProductHelpTopic(item.title || "", brief);
}), brief);

module.exports = { rankStoryKnowledge, requestedStoryBrief, introducesProductHelpTopic, relevantCreationKnowledge };
