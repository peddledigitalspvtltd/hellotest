const contracts = require("./knowledgeContracts.service");
const execution = require("./knowledgeExecution.service");
const ranking = require("./knowledgeRanking");
const { boundedRetrievalStage } = require("@hellotest/platform/backend/src/utils/knowledgeRetrievalTiming");

const array = (value) => Array.isArray(value) ? value : [];
const PLAN_SCOPE_BY_SOURCE_KIND = Object.freeze({
  requirement: "stories",
  release: "stories",
  sprint: "stories",
  test_case: "test-cases",
  test_suite: "test-cases",
  test_module: "test-cases",
  execution: "runs",
  execution_result: "runs",
  bug: "bugs",
  knowledge_item: "knowledge",
  file: "knowledge",
  text: "knowledge",
  chat: "knowledge",
  url: "knowledge",
  product_help: "knowledge"
});
const unique = (values) => [...new Set(values.filter(Boolean))];
const namedIdentifiers = (text) => require("./knowledgeLexicalQuery").extractIdentifiers(text, 3);
const followUp = require("./knowledgeFollowUp");
const identity = (hit) => hit.chunk_id || hit.citation?.id;
const packetHits = (hits, packet) => {
  const accepted = new Map(array(packet.evidence).map((item) => [item.evidence_id, item]));
  return hits.filter((hit) => accepted.has(hit.citation?.id)).map((hit) => ({
    ...hit, content: accepted.get(hit.citation.id).content, citation: { ...hit.citation }
  }));
};

const anchoredQueries = (queries, { question, hits, seen }) => {
  const anchors = new Set(`${question} ${hits.map((hit) => `${hit.title || ""} ${hit.content || ""}`).join(" ")}`
    .toLowerCase().match(/[a-z0-9][a-z0-9_-]{3,}/g) || []);
  return [...new Set(array(queries).map((value) => String(value).trim()).filter(Boolean))]
    .filter((query) => !seen.has(query.toLowerCase()) && (query.toLowerCase().match(/[a-z0-9][a-z0-9_-]{3,}/g) || []).some((word) => anchors.has(word)));
};

// Context retrieval is independent of answer generation and can be consumed by
// chat, agents, or the public ContextPacket endpoint. Dependencies are injected
// so the same budgets and authorization boundaries can be evaluated offline.
const retrieve = async ({ request, user, history = [], smartContext = {}, integration, intentPlan, followUpRounds = false, focusSourceIds = [], dependencies }) => {
  const { search, liveEvidence, planContext, merge, assess, planQueries, authorize, expandParents, expandRelationships, rerank, aggregates } = dependencies;
  const requestedStrategy = intentPlan?.retrieval_strategy === undefined ? 'hybrid_evidence' : intentPlan.retrieval_strategy;
  if (!['hybrid_evidence', 'graph_expand'].includes(requestedStrategy)) throw Object.assign(new Error('Choose a supported context retrieval strategy.'), { code: 'RETRIEVAL_PLAN_INVALID', statusCode: 400 });
  const forceGraph = requestedStrategy === 'graph_expand';
  const strategy = { requested: requestedStrategy, applied: 'hybrid_evidence', graph_expansion_status: forceGraph ? 'pending' : 'not_requested',
    graph_expansion_reason: null, graph_tool_calls: 0, graph_evidence_count: 0, graph_relationship_count: 0 };
  const graphProofIds = new Set();
  const budget = new contracts.RetrievalBudget(request.budgets);
  // Retrieval/enrichment must leave time to recheck live ACLs. Previously each
  // optional job could consume the entire budget and erase already-found hits.
  const authorizationReserveMs = Math.min(1_000, Math.max(1, Math.floor(budget.limits.deadline_ms / 6)));
  const stageTime = (cap, reserve = authorizationReserveMs) => Math.max(0, Math.min(cap, budget.remaining().deadline_ms - reserve));
  const stage = (task, code, timeoutMs) => boundedRetrievalStage(task, {
    timeoutMs, signal: execution.current()?.signal, code
  });
  const authorizeHits = (candidates, final = false) => candidates.length
    ? stage((signal) => authorize(candidates, { signal, timeoutMs: final ? budget.remaining().deadline_ms : stageTime(1_500) }),
      "AUTHORIZATION_TIMEOUT", final ? budget.remaining().deadline_ms : stageTime(1_500))
    : Promise.resolve({ allowed: [], denied_ids: [], partial: false });
  const filters = request.filters || {};
  const pinned = array(filters.source_ids).length || array(filters.collection_ids).length;
  const scopedLive = Object.keys(require('@hellotest/platform/backend/src/utils/agentEvidenceScopeSql').normalize(filters.evidence_scope)).length > 0;
  const exactAggregate = aggregates && require('./knowledgeAggregates.service').matchRequest({ question: request.query, history, filters });
  const scopeKinds = { stories: ['requirement','release','sprint'], 'test-cases': ['test_case','test_suite','test_module'], automation: ['test_case'], runs: ['execution','execution_result'], bugs: ['bug'] };
  const exactScopeKinds = { story_id: 'requirement', release_id: 'release', sprint_id: 'sprint', test_case_id: 'test_case', execution_id: 'execution', bug_id: 'bug' };
  const scopedKinds = Object.keys(filters.evidence_scope || {}).map(key => exactScopeKinds[key]).filter(Boolean);
  const nativeSourceKinds = scopedKinds.length
    ? unique(scopedKinds)
    : unique(array(filters.requested_scopes).flatMap(scope => scopeKinds[scope] || []));
  const requestedScopes = array(filters.requested_scopes).length ? filters.requested_scopes : unique(array(filters.source_kinds).map(kind => PLAN_SCOPE_BY_SOURCE_KIND[kind]).filter(Boolean));
  const route = planContext({ prompt: request.query, mode: "chat", history, requestedScopes, agentId: filters.agent_id });
  const explicitSelection = Array.isArray(filters.requested_scopes) || array(filters.source_kinds).length || pinned || scopedLive;
  if (intentPlan && !explicitSelection && route.route_confidence === 'low') {
    const confidence = intentPlan.confidence || 'low';
    const selected = array(intentPlan.context_scopes).filter(scope => require('@hellotest/contracts/agents/contextIntent').CONTEXT_SCOPES.includes(scope));
    route.route_confidence = confidence;
    route.route_resolution = 'structured_model';
    route.scope_widened = confidence === 'low';
    if (confidence !== 'low' && selected.length) {
      route.effective_scopes = unique([...selected,'knowledge']);
      route.priority_scopes = [...route.effective_scopes];
      route.live_scopes = route.effective_scopes.filter(scope => scope !== 'knowledge');
      const kinds = {stories:['requirement','release','sprint'],'test-cases':['test_case','test_suite','test_module'],automation:['test_case'],runs:['execution','execution_result'],bugs:['bug'],knowledge:['knowledge_item','file','text','chat','url']};
      route.indexed_source_kinds = unique(route.effective_scopes.flatMap(scope => kinds[scope] || []));
    }
  }
  const productGuide = route.query_category === "tool_help";
  const plannedKinds = unique(array(intentPlan?.source_kinds).map((kind) => String(kind || "").trim().toLowerCase()).filter((kind) => PLAN_SCOPE_BY_SOURCE_KIND[kind]));
  const plannedScopes = unique(plannedKinds.map((kind) => PLAN_SCOPE_BY_SOURCE_KIND[kind]));
  if (!productGuide && !array(filters.requested_scopes).length && !array(filters.source_kinds).length && !pinned && plannedScopes.length) {
    route.effective_scopes = unique([...plannedScopes, ...array(route.effective_scopes), "knowledge"]);
    route.priority_scopes = unique([...plannedScopes, ...array(route.priority_scopes)]).filter((scope) => route.effective_scopes.includes(scope));
    route.live_scopes = route.effective_scopes.filter((scope) => scope !== "knowledge");
    route.indexed_source_kinds = unique([...plannedKinds, ...array(route.indexed_source_kinds)]);
  }
  if (Array.isArray(filters.requested_scopes)) {
    route.effective_scopes = filters.requested_scopes.filter(scope => !productGuide || scope === 'knowledge');
    route.live_scopes = route.effective_scopes.filter(scope => scope !== 'knowledge');
    route.priority_scopes = array(route.priority_scopes).filter(scope => route.effective_scopes.includes(scope));
    const selectedKinds = { stories: ['requirement','release','sprint'], 'test-cases': ['test_case','test_suite','test_module'], automation: ['test_case'], runs: ['execution','execution_result'], bugs: ['bug'], knowledge: ['knowledge_item','file','text','chat','url'] };
    route.indexed_source_kinds = productGuide
      ? route.effective_scopes.includes('knowledge') ? ['product_help'] : []
      : unique(filters.requested_scopes.flatMap(scope => selectedKinds[scope] || []));
  }
  route.information_needs = unique([...array(intentPlan?.information_needs), ...array(route.information_needs)]).slice(0, 12);
  route.intent_plan_applied = Boolean(plannedKinds.length || array(intentPlan?.queries).length || forceGraph);
  // Only needs the planner named are checked for coverage; the route's generic default sentence says nothing specific.
  const plannedNeeds = unique(array(intentPlan?.information_needs)).slice(0, 8);
  route.query_class = intentPlan?.confidence && intentPlan.confidence !== 'low' && intentPlan.query_class || request.query_class;
  const allowedKinds = new Set(route.indexed_source_kinds || []);
  const selectedKinds = Array.isArray(filters.requested_scopes) && array(filters.source_kinds).length ? filters.source_kinds.filter(kind => allowedKinds.has(kind)) : filters.source_kinds;
  const indexedSelectionConflict = Array.isArray(filters.requested_scopes) && (
    productGuide && !filters.requested_scopes.includes('knowledge')
    || array(filters.source_kinds).length > 0 && !array(selectedKinds).length
  );
  const effectiveFilters = array(filters.source_kinds).length || pinned ? {...filters,...(Array.isArray(filters.requested_scopes) ? {source_kinds:array(filters.source_kinds).length ? selectedKinds : route.indexed_source_kinds} : {})} : { ...filters, source_kinds: route.indexed_source_kinds };
  const projectScope = { project_id: request.project_id, app_type_id: filters.app_type_id || null, filters: effectiveFilters, context_route: route };
  execution.emit("QUERY_UNDERSTANDING", "completed", { query_class: request.query_class });
  execution.emit("AUTHORIZATION", "started");
  const results = [];
  const errors = [];
  const rounds = [];
  const relationships = [];
  const seen = new Set();
  let hits = [];
  let live = { hits: [], counts: {}, route };
  let candidateCount = 0;
  let embeddingBatchCount = 0;
  let degraded = false;
  let partialAuthorization = false;
  let skippedQueryCount = 0;
  let accessChangedBeforeAssembly = false;
  const searchMode = execution.current()?.searchMode || "hybrid";
  const computedEvidence = () => exactAggregate ? live.hits.find(hit => hit.computed_fact === true) : null;
  const rankedHits = () => {
    const limit = Math.min(budget.limits.max_evidence_items, 30);
    const ranked = merge(results, limit, { perSourceCap: pinned ? ranking.PINNED_PER_SOURCE_CAP : ranking.PER_SOURCE_CAP, primaryQuery: request.query });
    const exact = computedEvidence();
    return exact ? [exact, ...ranked.filter(hit => identity(hit) !== identity(exact))].slice(0, limit) : ranked;
  };
  // A short question that leans on an earlier one is also searched as that earlier question + this one.
  const resolvedFollowUps = followUp.buildSeedQueries(request.query, history).slice(1);
  let initialQueries = Array.isArray(filters.requested_scopes) && !filters.requested_scopes.length ? [] : [...new Set([request.query, ...array(intentPlan?.queries), smartContext.query, route.retrieval_query, ...resolvedFollowUps].filter(Boolean))]
    .slice(0, Math.min(5, budget.remaining().queries));
  let queries = initialQueries;
  execution.emit("RETRIEVAL_PLANNING", "completed", { query_count: queries.length });
  while (queries.length && budget.canContinue()) {
    // A question that names an entity (STORY-12, TC-0045) can start the graph walk
    // straight away, as a third channel beside lexical and dense search, because its
    // seeds come from the question rather than from whichever passages ranked.
    const ownIdentifiers = namedIdentifiers(request.query);
    // A follow-up that names nothing itself inherits the entities of the turns before it.
    const anchorIdentifiers = ownIdentifiers.length ? ownIdentifiers : (resolvedFollowUps.length ? followUp.recentIdentifiers(history, { limit: 2 }) : []);
    const hasFocus = array(focusSourceIds).length > 0 && resolvedFollowUps.length > 0;
    const anchoredCandidate = !forceGraph && !rounds.length && !strategy.graph_tool_calls && (anchorIdentifiers.length > 0 || hasFocus)
      && ["LOOKUP", "ANALYTICAL", "INVESTIGATIVE"].includes(request.query_class);
    const graphEligible = (forceGraph || anchoredCandidate) && !strategy.graph_tool_calls && expandRelationships && !scopedLive && !pinned && !array(filters.source_kinds).length && !filters.as_of;
    const graphToolReserve = graphEligible && budget.remaining().tool_calls >= 2 ? 1 : 0;
    // A wide search is useful for finding possible passages, but unrelated
    // project snapshots must not become an answer to an unmatched question.
    const weakUnscopedSearch = !explicitSelection && route.scope_widened && route.query_category === "project_knowledge" && request.query_class === "SEARCH";
    const liveEnabled = !productGuide && (!weakUnscopedSearch || exactAggregate) && (!Array.isArray(filters.requested_scopes) || array(route.live_scopes).length > 0) && !rounds.length && (!pinned || scopedLive) && !filters.as_of && budget.remaining().tool_calls >= 2 + graphToolReserve;
    // Reserve part of the candidate budget for current native facts. Previously
    // indexed queries could consume every slot before the failed run or pinned
    // Story was added, silently losing the very evidence the user selected.
    const remainingCandidates = Math.max(0, budget.limits.max_candidates - candidateCount);
    // A selected graph read needs candidate capacity as well as a tool slot.
    // Hybrid search commonly examines its entire candidate allowance even
    // when it returns few hits; reserve bounded graph capacity beforehand.
    const graphCandidateReserve = graphToolReserve ? Math.min(6, Math.max(0, remainingCandidates - 1)) : 0;
    const searchCandidateBudget = remainingCandidates - graphCandidateReserve;
    const scopedRunDetails = Object.keys(filters.evidence_scope || {}).length > 0 && array(route.live_scopes).includes('runs');
    const liveCandidateBudget = liveEnabled
      ? Math.min(Math.max(scopedRunDetails ? 12 : 1, array(route.live_scopes).length), Math.max(1, Math.floor(searchCandidateBudget / 2)), searchCandidateBudget)
      : 0;
    const indexedCandidateBudget = searchCandidateBudget - liveCandidateBudget;
    const anchoredGraph = anchoredCandidate && graphEligible && graphToolReserve === 1 && budget.remaining().tool_calls >= (liveEnabled ? 3 : 2);
    if (!budget.consumeRound(queries.length, (liveEnabled ? 2 : 1) + (anchoredGraph ? 1 : 0))) break;
    queries.forEach((query) => seen.add(query.toLowerCase()));
    const before = new Set(hits.map(identity));
    execution.emit(searchMode === "keyword" ? "LEXICAL_SEARCH" : "HYBRID_SEARCH", "started", { round: rounds.length + 1 });
    execution.emit("KNOWLEDGE_REPO_SEARCH", "started", { round: rounds.length + 1,
      message: `Searching the Knowledge Repository${rounds.length ? " again" : ""} with ${queries.length} focused quer${queries.length === 1 ? "y" : "ies"}.` });
    if (liveEnabled) execution.emit("STRUCTURED_LOOKUP", "started");
    try {
      const searchTimeoutMs = stageTime(5_000, authorizationReserveMs * 2);
      const liveTimeoutMs = Math.min(2_500, searchTimeoutMs);
      const readIndexed = (maxCandidates, timeoutMs) => stage((signal) => search({ queries, mode: searchMode,
        projectId: request.project_id, filters: effectiveFilters, integrationId: integration?.id, user, signal,
        timeoutMs: Math.max(1, timeoutMs - Math.min(50, Math.floor(timeoutMs / 10))), maxCandidates
      }), "INDEXED_SEARCH_TIMEOUT", timeoutMs);
      const jobs = [indexedSelectionConflict || !indexedCandidateBudget ? Promise.resolve({results:[],errors:[]}) : readIndexed(indexedCandidateBudget, searchTimeoutMs)];
      // A trusted calculation owns the native evidence slot for its exact
      // request. Ordinary snapshots supply evidence when calculation declines.
      const liveWithAggregates = async (signal) => {
        if (exactAggregate) {
          const computed = await boundedRetrievalStage(aggregateSignal => aggregates({ projectId: request.project_id, user,
            question: request.query, history, filters, signal: aggregateSignal }),
          { timeoutMs: Math.min(1_500, Math.max(1, liveTimeoutMs - 250)), signal, code: "AGGREGATE_TIMEOUT" }).catch(() => []);
          if (array(computed).length) return { hits: computed, counts: {}, route };
        }
        signal?.throwIfAborted();
        return liveEvidence({ projectId: request.project_id, appTypeId: filters.app_type_id, prompt: request.query, user, route,
          sourceKinds: scopedLive ? nativeSourceKinds : effectiveFilters.source_kinds, evidenceScope: filters.evidence_scope, signal, timeoutMs: liveTimeoutMs });
      };
      const liveIndex = liveEnabled ? jobs.push(stage(liveWithAggregates, "LIVE_CONTEXT_TIMEOUT", liveTimeoutMs)) - 1 : -1;
      let graphIndex = -1;
      if (anchoredGraph) {
        strategy.graph_tool_calls = 1;
        strategy.graph_expansion_status = 'started';
        execution.emit("RELATIONSHIP_SEARCH", "started", { round: 1, message: "Following relationships from the records named in the question." });
        const graphTimeoutMs = Math.min(1_500, searchTimeoutMs);
        graphIndex = jobs.push(stage((signal) => expandRelationships({ signal, timeoutMs: graphTimeoutMs, mode: searchMode, maxCandidates: graphCandidateReserve, projectId: request.project_id, app_type_id: filters.app_type_id,
          ...(Array.isArray(filters.requested_scopes) ? { sourceKinds: route.indexed_source_kinds } : {}), user, hits: [], query: request.query, limit: 6,
          identifiers: anchorIdentifiers, focusSourceIds: hasFocus ? array(focusSourceIds).slice(0, 6) : [] }), "RELATIONSHIP_SEARCH_TIMEOUT", graphTimeoutMs)) - 1;
      }
      const settled = await Promise.allSettled(jobs);
      execution.assertActive();
      // A one-candidate request tries its explicitly selected live fact first.
      // If that fact is absent/unavailable, spend the same reserved slot on an
      // allowed KB lookup; do not return empty context solely due to reservation.
      if (!indexedCandidateBudget && !indexedSelectionConflict && searchCandidateBudget > 0
        && !(liveIndex >= 0 && settled[liveIndex]?.status === "fulfilled" && array(settled[liveIndex].value?.hits).length) && stageTime(5_000) > 0) {
        [settled[0]] = await Promise.allSettled([readIndexed(searchCandidateBudget, stageTime(5_000))]);
      }
      for (const [index, entry] of settled.entries()) {
        if (entry.status === "rejected") {
          if (entry.reason?.name === "AbortError") throw entry.reason;
          degraded = true;
          errors.push(entry.reason?.code || "RETRIEVAL_UNAVAILABLE");
          if (index === graphIndex) { strategy.graph_expansion_status = 'failed'; strategy.graph_expansion_reason = entry.reason?.code || 'EXPANSION_UNAVAILABLE'; execution.emit("RELATIONSHIP_SEARCH", "failed"); }
          continue;
        }
        if (index === graphIndex) {
          const additions = array(entry.value.results).slice(0, Math.max(0, budget.limits.max_candidates - candidateCount));
          strategy.applied = 'graph_expand'; strategy.graph_expansion_status = 'completed';
          additions.forEach(item => { const id = item.citation?.id || (item.chunk_id ? `K-${item.chunk_id}` : null); if (id && !item.graph_neighbour) graphProofIds.add(id); });
          errors.push(...array(entry.value.retrieval?.error_codes));
          degraded ||= Boolean(entry.value.retrieval?.degraded);
          candidateCount += additions.length;
          results.push({ query: "relationship_search", result: { ...entry.value, results: additions }, counted: true });
          relationships.push(...array(entry.value.relationships));
          execution.emit("RELATIONSHIP_SEARCH", "completed", { evidence_count: additions.length });
        } else if (index === liveIndex) {
          live = entry.value;
          // Snapshot builders can return several scopes. The model context is
          // bounded by the caller's candidate limit even for live evidence.
          const indexedWork = results.filter(item => !item.counted).reduce((count, item) => count
            + Math.max(array(item.result?.results).length, Number(item.result?.retrieval?.candidate_count || 0)), 0);
          const unusedIndexedBudget = Math.max(0, indexedCandidateBudget - indexedWork);
          live.hits = array(live.hits).slice(0, liveCandidateBudget + unusedIndexedBudget);
          results.push({ query: "authoritative live project context", result: { results: live.hits, retrieval: { mode: "live_project", result_count: live.hits.length } } });
        } else {
          results.push(...array(entry.value.results));
          embeddingBatchCount += Number(entry.value.embedding_batch_count || 0);
          skippedQueryCount += Number(entry.value.skipped_query_count || 0);
          errors.push(...array(entry.value.errors).map((error) => error?.code || "SEARCH_UNAVAILABLE"));
          degraded ||= array(entry.value.errors).length > 0;
        }
      }
      const reservedLiveCandidates = results.filter(entry => !entry.counted && entry.result.retrieval?.mode === "live_project")
        .reduce((count, entry) => count + array(entry.result.results).length, 0);
      for (const entry of results) {
        const available = Math.max(0, budget.limits.max_candidates - graphCandidateReserve - candidateCount
          - (entry.result.retrieval?.mode === "live_project" ? 0 : reservedLiveCandidates));
        if (entry.counted) continue;
        entry.result.results = array(entry.result.results).slice(0, available);
        candidateCount += Math.min(available, Math.max(entry.result.results.length, Number(entry.result.retrieval?.candidate_count || 0)));
        entry.counted = true;
      }
      const summaries = results.map((entry) => entry.result.retrieval || {});
      errors.push(...summaries.flatMap((item) => array(item.error_codes)));
      degraded ||= summaries.some((item) => item.degraded);
      partialAuthorization ||= summaries.some((item) => item.source_acl?.partial || item.partial_authorization);
      execution.emit(searchMode === "keyword" ? "LEXICAL_SEARCH" : "HYBRID_SEARCH", "completed", { candidate_count: candidateCount });
      execution.emit("KNOWLEDGE_REPO_SEARCH", "completed", { candidate_count: candidateCount,
        message: `Knowledge Repository search found ${candidateCount} authorized candidate${candidateCount === 1 ? "" : "s"}.` });
      if (liveEnabled) execution.emit("STRUCTURED_LOOKUP", "completed", { evidence_count: live.hits.length });
      if (summaries.some((item) => item.vector_mode && item.vector_mode !== "not_applicable" && item.vector_mode !== "disabled")) {
        execution.emit("SEMANTIC_SEARCH", "completed", { degraded });
      }
      // RRF is ranking, not a claim that a cross-encoder reranker ran.
      hits = rankedHits();
      const authorized = await authorizeHits(hits);
      hits = authorized.allowed;
      partialAuthorization ||= Boolean(authorized.partial || authorized.denied_ids?.length);
      execution.emit("AUTHORIZATION", "completed", { evidence_count: hits.length, partial: partialAuthorization });
      const needsMore = assess(hits, { contextRoute: route, question: request.query, informationNeeds: plannedNeeds }).requires_more_context;
      if ((!rounds.length || forceGraph && !strategy.graph_tool_calls) && hits.length && (needsMore || forceGraph) && stageTime(1_500, authorizationReserveMs * 2) > 0) {
        const expansionJobs = [];
        const expansionTimeoutMs = stageTime(1_500, authorizationReserveMs * 2);
        // An explicit graph strategy spends its one expansion allowance on
        // relationships rather than letting optional parent excerpts starve it.
        if (!forceGraph && expandParents && candidateCount < budget.limits.max_candidates && budget.reserve({ toolCalls: 1 })) {
          execution.emit("PARENT_EXPANSION", "started");
          expansionJobs.push({ stage: "PARENT_EXPANSION", job: stage((signal) => expandParents({ signal, timeoutMs: expansionTimeoutMs, maxCandidates: Math.max(0, budget.limits.max_candidates - candidateCount), projectId: request.project_id, user, hits, window: 1, limit: Math.min(8, budget.remaining().candidates), asOf: filters.as_of }), "PARENT_EXPANSION_TIMEOUT", expansionTimeoutMs) });
        }
        if (expandRelationships && !scopedLive && !pinned && !array(filters.source_kinds).length && !filters.as_of && !(anchoredGraph && !forceGraph)
          && candidateCount < budget.limits.max_candidates && (forceGraph || ["LOOKUP", "ANALYTICAL", "INVESTIGATIVE"].includes(request.query_class)) && budget.reserve({ toolCalls: 1 })) {
          strategy.graph_tool_calls = 1;
          strategy.graph_expansion_status = 'started';
          execution.emit("RELATIONSHIP_SEARCH", "started");
          expansionJobs.push({ stage: "RELATIONSHIP_SEARCH", job: stage((signal) => expandRelationships({ signal, timeoutMs: expansionTimeoutMs, mode: searchMode, maxCandidates: Math.max(0, budget.limits.max_candidates - candidateCount), projectId: request.project_id, app_type_id:filters.app_type_id,
            ...(Array.isArray(filters.requested_scopes)?{sourceKinds:route.indexed_source_kinds}:{}), user, hits, query: request.query, limit: 6 }), "RELATIONSHIP_SEARCH_TIMEOUT", expansionTimeoutMs) });
        }
        const expansions = await Promise.allSettled(expansionJobs.map((item) => item.job));
        execution.assertActive();
        for (const [index, expansion] of expansions.entries()) {
          if (expansion.status === "rejected") {
            execution.assertActive();
            degraded = true;
            errors.push(expansion.reason?.code || "EXPANSION_UNAVAILABLE");
            if (expansionJobs[index].stage === 'RELATIONSHIP_SEARCH') {
              strategy.graph_expansion_status = 'failed';
              strategy.graph_expansion_reason = expansion.reason?.code || 'EXPANSION_UNAVAILABLE';
            }
            execution.emit(expansionJobs[index].stage, "failed");
            continue;
          }
          const additions = array(expansion.value.results).slice(0, Math.max(0, budget.limits.max_candidates - candidateCount));
          if (expansionJobs[index].stage === 'RELATIONSHIP_SEARCH') {
            strategy.applied = 'graph_expand'; strategy.graph_expansion_status = 'completed';
            additions.forEach(item => { const id = item.citation?.id || (item.chunk_id ? `K-${item.chunk_id}` : null); if (id) graphProofIds.add(id); });
          }
          errors.push(...array(expansion.value.retrieval?.error_codes));
          degraded ||= Boolean(expansion.value.retrieval?.degraded);
          candidateCount += additions.length;
          // Retain the native expansion contract. Graph witnesses deliberately
          // have no similarity score; fusion needs their witnessed relationship
          // provenance to distinguish them from weak semantic search matches.
          results.push({ query: expansionJobs[index].stage.toLowerCase(), result: { ...expansion.value, results: additions }, counted: true });
          relationships.push(...array(expansion.value.relationships));
          execution.emit(expansionJobs[index].stage, "completed", { evidence_count: additions.length });
        }
        hits = rankedHits();
        const expandedAccess = await authorizeHits(hits);
        hits = expandedAccess.allowed;
        partialAuthorization ||= Boolean(expandedAccess.partial);
      }
      const sufficiency = assess(hits, { contextRoute: route, question: request.query, informationNeeds: plannedNeeds });
      execution.emit("CONTEXT_SUFFICIENCY", "completed", { evidence_count: hits.length, round: rounds.length + 1,
        message: sufficiency.requires_more_context
          ? `Found ${hits.length} usable source${hits.length === 1 ? "" : "s"}; checking for more supporting context.`
          : `Found sufficient context from ${hits.length} authorized source${hits.length === 1 ? "" : "s"}.` });
      const novelty = hits.filter((hit) => !before.has(identity(hit))).length;
      rounds.push({ round: rounds.length + 1, query_count: queries.length, evidence_after: hits.length, new_evidence_count: novelty });
      if (hits.length && !sufficiency.requires_more_context) { budget.terminate(contracts.TERMINATION_REASONS.CONTEXT_SUFFICIENT); break; }
      if (candidateCount >= budget.limits.max_candidates) { budget.terminate(contracts.TERMINATION_REASONS.CANDIDATE_BUDGET); break; }
      if (rounds.length > 1 && !novelty) { budget.terminate(contracts.TERMINATION_REASONS.EVIDENCE_SATURATED); break; }
      // A further round uses bounded deterministic query variants, never a model,
      // so it needs permission to continue rather than a model integration.
      if (!budget.canContinue() || !(integration || followUpRounds) || !planQueries || budget.remaining().tool_calls < 2) break;
      execution.emit("RETRIEVAL_PLANNING", "started", { round: rounds.length + 1 });
      if (!budget.reserve({ toolCalls: 1 })) break;
      const planningTimeoutMs = stageTime(2_000);
      const plan = await stage((signal) => planQueries({ integration, question: request.query, hits, history, projectScope, reviewedContext: smartContext.reviewed_context, openNeeds: sufficiency.uncovered_needs, signal, timeoutMs: planningTimeoutMs }), "RETRIEVAL_PLANNING_TIMEOUT", planningTimeoutMs);
      queries = anchoredQueries(plan.search_queries || plan.queries, { question: request.query, hits, seen }).slice(0, budget.remaining().queries);
      execution.emit("RETRIEVAL_PLANNING", "completed", { query_count: queries.length });
      if (!queries.length) budget.terminate(contracts.TERMINATION_REASONS.NO_NEW_QUERY);
    } catch (error) {
      execution.assertActive();
      if (error?.name === "AbortError") throw error;
      errors.push(error?.code || "RETRIEVAL_UNAVAILABLE");
      degraded = true;
      if (error?.code === "DEADLINE_EXCEEDED") budget.terminate(contracts.TERMINATION_REASONS.DEADLINE);
      break;
    }
  }
  // A planner or expansion can outlive the access decision from initial search.
  // Context-only consumers receive the same final access gate as chat.
  if (hits.length) {
    try {
      if (budget.remaining().deadline_ms <= 0) throw Object.assign(new Error("Deadline reached before final authorization."), { code: "DEADLINE_EXCEEDED" });
      const access = await authorizeHits(hits, true);
      hits = access.allowed;
      accessChangedBeforeAssembly = Boolean(access.denied_ids?.length);
      partialAuthorization ||= Boolean(access.partial || access.denied_ids?.length);
    } catch (error) {
      execution.assertActive();
      hits = [];
      accessChangedBeforeAssembly = true;
      partialAuthorization = true;
      degraded = true;
      errors.push(error.code || "AUTHORIZATION_RECHECK_UNAVAILABLE");
      if (error.code === "DEADLINE_EXCEEDED") budget.terminate(contracts.TERMINATION_REASONS.DEADLINE);
    }
  }
  // Optional cross-encoder rerank of the top candidates. It runs after the final
  // access check, so only evidence the caller may see is ever sent to it, and a
  // failure leaves the fused order in place and is reported, never hidden.
  let reranking = { applied: false, reason: rerank ? "not_attempted" : "not_available" };
  const computed = computedEvidence();
  const retainedComputation = computed && hits.some(hit => identity(hit) === identity(computed));
  if (rerank && hits.length > 1 && !retainedComputation && budget.remaining().deadline_ms > 0 && budget.limits.max_reranker_candidates !== 0) {
    execution.emit("RERANKING", "started", { message: "Reranking the top passages with the configured relevance model." });
    try {
      const candidates = hits.slice(0, Math.max(2, Math.min(budget.limits.max_reranker_candidates || 40, 100)));
      const result = await stage((signal) => rerank({ query: request.query, hits: candidates, signal }), "RERANKING_TIMEOUT", Math.max(1, Math.min(2_500, budget.remaining().deadline_ms)));
      if (result.applied) {
        // The cross-encoder's score is the absolute relevance for the reranked head.
        hits = [...result.hits.map((hit) => hit.rerank_score != null ? { ...hit, relevance: hit.rerank_score } : hit), ...hits.slice(candidates.length)];
        reranking = { applied: true, type: result.type, scored: result.scored };
      } else {
        reranking = { applied: false, reason: result.reason };
      }
      execution.emit("RERANKING", "completed", { evidence_count: hits.length });
    } catch (error) {
      execution.assertActive();
      if (error?.name === "AbortError") throw error;
      reranking = { applied: false, reason: error?.code || "unavailable" };
      errors.push(error?.code || "RERANKING_UNAVAILABLE");
      degraded = true;
      execution.emit("RERANKING", "failed", { error_code: error?.code || "RERANKING_UNAVAILABLE" });
    }
  }
  if (!hits.length && errors.some((code) => /TIMEOUT|DEADLINE_EXCEEDED/.test(code))) budget.terminate(contracts.TERMINATION_REASONS.DEADLINE);
  if (!budget.termination_reason) budget.terminate(hits.length
    ? assess(hits, { contextRoute: route, question: request.query, informationNeeds: plannedNeeds }).requires_more_context
      ? contracts.TERMINATION_REASONS.NO_NEW_QUERY : contracts.TERMINATION_REASONS.CONTEXT_SUFFICIENT
    : contracts.TERMINATION_REASONS.NO_EVIDENCE);
  if (forceGraph && strategy.graph_expansion_status === 'pending') {
    strategy.graph_expansion_status = 'skipped';
    // A model request is not authority to broaden selectors or reset a budget.
    strategy.graph_expansion_reason = !expandRelationships ? 'adapter_unavailable'
      : scopedLive ? 'selected_evidence_scope' : pinned ? 'selected_sources_or_collections'
        : array(filters.source_kinds).length ? 'selected_source_kinds' : filters.as_of ? 'historical_scope'
          : budget.limits.max_tool_calls <= budget.tool_calls_used ? 'tool_call_budget'
            : budget.limits.max_candidates <= candidateCount ? 'candidate_budget'
              : stageTime(1_500, authorizationReserveMs * 2) <= 0 ? 'deadline_budget'
                : !budget.limits.max_rounds ? 'retrieval_round_budget' : !budget.limits.max_queries ? 'query_budget'
                  : !hits.length ? 'no_authorized_seeds' : 'retrieval_stopped';
  }
  const liveMetadata = (evidence) => {
    const visible = new Set(evidence.map(identity));
    const allowedLive = live.hits.filter((hit) => visible.has(identity(hit)));
    const scopes = new Set(allowedLive.map((hit) => String(hit.source_id || "").replace(`live-project-${request.project_id}-`, "")));
    const countScopes = { stories: "stories", test_cases: "test-cases", runs: "runs", environments: "execution-context", configurations: "execution-context", repository_objects: "object-repository", bugs: "bugs" };
    return { live_context_count: allowedLive.length,
      live_context_counts: Object.fromEntries(Object.entries(live.counts || {}).filter(([key]) => scopes.has(countScopes[key]))) };
  };
  const retrieval = {
    chain_strategy: "authorized-hybrid+reciprocal-rank-fusion+bounded-expansion",
    retrieval_strategy: strategy,
    retrieval_request: request, query_class: request.query_class, context_route: route,
    search_mode: searchMode, cost_limited_keyword_mode: searchMode === "keyword", skipped_query_count: skippedQueryCount, budget_partial: skippedQueryCount > 0,
    candidate_count: candidateCount, query_count: seen.size, query_chain: accessChangedBeforeAssembly ? [request.query] : [...seen], seed_query_count: initialQueries.length,
    retrieval_rounds: rounds, retrieval_round_count: rounds.length, embedding_batch_count: embeddingBatchCount, reranking,
    ...liveMetadata(hits),
    evidence_sufficiency: assess(hits, { contextRoute: route, question: request.query, informationNeeds: plannedNeeds }),
    degraded, partial_authorization: partialAuthorization, retrieval_error_count: errors.length,
    error_codes: [...new Set(errors)], retrieval_failed: !hits.length && errors.length > 0,
    vector_modes: [...new Set(results.map((entry) => entry.result.retrieval?.vector_mode).filter(Boolean))]
  };
  execution.emit("CONTEXT_ASSEMBLY", "started");
  const selectedProofs = new Set(hits.map(hit => hit.citation?.id || `K-${hit.chunk_id}`).filter(Boolean));
  const evidenceRelationships = relationships.filter(edge => array(edge.evidence_ids).length && edge.evidence_ids.every(id => selectedProofs.has(id))
    && (edge.endpoints_authorized === true || hits.some(hit => hit.source_id === edge.source_canonical_id) && hits.some(hit => hit.source_id === edge.target_canonical_id)));
  // Stage failures do not identify unavailable sources: local evidence can stay
  // accessible after an embedding or optional enrichment provider times out.
  const packet = contracts.buildContextPacket({ retrievalRequest: request, interpretedRequest: route, evidence: hits, relationships: evidenceRelationships, authorization: { project_scope_enforced: true, source_acl_enforced: true, authorization_partial: partialAuthorization }, retrieval, budget });
  const graphRelationships = packet.relationships.filter(edge => array(edge.evidence_ids).some(id => graphProofIds.has(id)));
  strategy.graph_evidence_count = new Set(graphRelationships.flatMap(edge => edge.evidence_ids).filter(id => graphProofIds.has(id))).size;
  strategy.graph_relationship_count = graphRelationships.length;
  packet.retrieval.retrieval_strategy = { ...strategy };
  hits = packetHits(hits, packet);
  Object.assign(retrieval, liveMetadata(hits));
  Object.assign(retrieval, { context_packet: packet, budget: budget.snapshot(), termination_reason: budget.termination_reason, result_count: hits.length, grounded_result_count: hits.length, returned_count: hits.length });
  execution.emit("CONTEXT_ASSEMBLY", "completed", { evidence_count: hits.length });
  return { request, packet, hits, retrieval, budget, projectScope, route };
};

module.exports = { retrieve, packetHits, anchoredQueries };
