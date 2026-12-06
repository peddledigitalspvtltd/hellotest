export type GraphViewNode = { id: string; kind: string; title: string; ref_id?: string; source_id?: string; observed_at?: string; aliases?: string[]; metadata?: Record<string, unknown>; source_version?: string | number; source_status?: string; evidence_state?: string; valid_from?: string | null; valid_to?: string | null };
export type GraphViewEdge = { id: string; source: string; target: string; type: string; provenance_type: string; evidence_ids: string[]; observed_at?: string; confidence?: number | null; valid_from?: string | null; valid_to?: string | null; metadata?: Record<string,unknown> };
export const graphLabel = (value: string) => String(value || '').replace(/[_.-]/g, ' ').toLowerCase().replace(/^./, letter => letter.toUpperCase());
export function graphNodeTitle(node: GraphViewNode) { return node.kind==='task'&&node.title===node.metadata?.feature_id ? graphLabel(node.title.replace(/^ai\./,'')) : node.title; }
const KIND_LABELS: Record<string, string> = {
  requirement: 'Story', test_case: 'Test Case', execution: 'Test Run', execution_result: 'Test result', bug: 'Defect', test_suite: 'Test Suite', test_module: 'Test Module',
  release: 'Release', sprint: 'Sprint', knowledge_item: 'Knowledge note', text: 'Pasted note', file: 'File', url: 'Web page', chat: 'Chat excerpt',
  // Context graph nodes, named for what they mean to a reader rather than how they are stored.
  task: 'AI task', context_packet: 'Evidence given to the AI', decision_event: 'What happened', source_evidence: 'Source passage', knowledge_graph_edge: 'Link used',
  live_snapshot: 'Project snapshot', product_help: 'Product guide', policy_check: 'Access policy check', session: 'Chat session'
};
export function graphKindLabel(kind: string) { return KIND_LABELS[kind] || graphLabel(kind); }
/** The plural shown beside a count, such as "118 Stories". */
export function graphKindPlural(kind: string) {
  const label = graphKindLabel(kind);
  return /y$/.test(label) ? label.replace(/y$/, 'ies') : /s$/.test(label) ? label : `${label}s`;
}
/** One plain sentence for each relationship type, in the direction the arrow points. */
export const RELATION_PLAIN: Record<string, string> = {
  TESTS: 'A Test Case covers a Story',
  EXECUTED_IN: 'A Test Case was run in a Test Run',
  HAS_DEFECT: 'A Story, Test Case or Run has a linked Defect',
  PART_OF: 'A record belongs to a suite, module, release or sprint',
  AUTOMATES: 'An automation case automates a manual Test Case',
  MENTIONS: 'A note quotes the record\'s ID',
  RELATED_TO: 'A source says the records are related', DEPENDS_ON: 'A source says one depends on the other',
  DERIVED_FROM: 'A source says one was derived from the other', USES: 'A source says one uses the other',
  USES_KNOWLEDGE_RELATIONSHIP: 'The AI was given this connection', RETRIEVED_EVIDENCE: 'The AI was given this passage'
};
export function graphRelationPlain(type: string) { return RELATION_PLAIN[type] || graphLabel(type); }
/** Where to begin: the best-connected everyday record, preferring Stories, then Test Cases, Runs, Defects. */
export function pickStartHub<T extends { kind: string; connections: number }>(hubs: T[]): T | undefined {
  for (const kind of ['requirement', 'test_case', 'execution', 'bug', 'release', 'sprint']) {
    const best = hubs.filter(hub => hub.kind === kind).sort((a, b) => b.connections - a.connections)[0];
    if (best) return best;
  }
  return hubs[0];
}
/** Hubs grouped by kind in a fixed order, so the same project always lists the same way. */
export function groupHubs<T extends { kind: string; connections: number }>(hubs: T[]) {
  const order = ['requirement', 'test_case', 'execution', 'bug', 'release', 'sprint'];
  return order.map(kind => ({ kind, hubs: hubs.filter(hub => hub.kind === kind).sort((a, b) => b.connections - a.connections) })).filter(group => group.hubs.length);
}
/** "Stories 118 · Test Cases 205": the share of the graph, for the overview. */
export function graphCoverageNote(total: number, connected: number) {
  if (!total) return 'Nothing is indexed yet.';
  const percent = Math.round((connected / total) * 100);
  return `${connected.toLocaleString()} of ${total.toLocaleString()} records (${percent}%) are linked to another record.`;
}
/** A plain summary of one recorded AI task: how much evidence it received and from how many records. */
export function summarizeContextGraph(nodes: GraphViewNode[]) {
  const count = (kind: string) => nodes.filter(node => node.kind === kind).length;
  const passages = count('source_evidence');
  const nativeKinds = ['requirement', 'test_case', 'execution', 'execution_result', 'bug', 'test_suite', 'test_module', 'release', 'sprint', 'knowledge_item', 'text', 'file', 'url', 'chat'];
  const records = nodes.filter(node => nativeKinds.includes(node.kind)).length;
  const sent = nodes.some(node => node.kind === 'decision_event' && /sent to model/i.test(node.title));
  const cited = nodes.some(node => node.kind === 'decision_event' && /citations recorded/i.test(node.title));
  const parts = [passages || records ? `HelloTest retrieved ${passages || records} ${passages ? (passages === 1 ? 'passage' : 'passages') : (records === 1 ? 'record' : 'records')}${passages && records ? ` from ${records} ${records === 1 ? 'record' : 'records'}` : ''} for this task.` : 'No evidence was retrieved for this task.'];
  parts.push(sent ? 'The evidence was handed to the model.' : 'The record does not confirm the evidence reached the model.');
  if (cited) parts.push('The answer recorded citations.');
  return parts.join(' ');
}
export function graphProofLabel(provenance: string) {
  return ({DETERMINISTIC:'Native relationship',HUMAN_VERIFIED:'Reviewed relationship',SOURCE_EXPLICIT:'Source assertion',OBSERVED_EVENT:'Recorded event'} as Record<string,string>)[provenance] || graphLabel(provenance);
}
export function graphDate(value?: string | null) {
  if (!value) return 'Not recorded';
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? 'Not recorded' : date.toLocaleString(undefined,{dateStyle:'medium',timeStyle:'short'});
}
export function canOpenGraphSource(node: GraphViewNode) { return Boolean(node.source_id && node.source_id !== 'hellotest-product-help' && !['product_help','live_snapshot'].includes(node.kind) && node.metadata?.indexed !== false); }
/** Display only persisted endpoints. Filtering changes the view, never the graph or its proof. */
export function filterGraph(nodes: GraphViewNode[], edges: GraphViewEdge[], filters: {query?: string; kind?: string; relation?: string; provenance?: string}) {
  const ids = new Set(nodes.map(node => node.id));
  const valid = edges.filter(edge => ids.has(edge.source) && ids.has(edge.target));
  const eligible = valid.filter(edge => (!filters.relation || edge.type === filters.relation) && (!filters.provenance || edge.provenance_type === filters.provenance));
  const query = filters.query?.trim().toLocaleLowerCase();
  const matching = new Set(nodes.filter(node => (!filters.kind || node.kind === filters.kind) && (!query || [node.title,node.id,node.ref_id,...(node.aliases || [])].filter(Boolean).join(' ').toLocaleLowerCase().includes(query))).map(node => node.id));
  const bounded = Boolean(query || filters.kind || filters.relation || filters.provenance);
  const shownEdges = bounded ? eligible.filter(edge => matching.has(edge.source) && matching.has(edge.target)) : eligible;
  const related = new Set(shownEdges.flatMap(edge => [edge.source,edge.target]));
  const shownNodes = nodes.filter(node => matching.has(node.id) && (!(filters.relation || filters.provenance) || related.has(node.id)));
  const shownIds = new Set(shownNodes.map(node => node.id));
  return {nodes:shownNodes,edges:shownEdges.filter(edge=>shownIds.has(edge.source)&&shownIds.has(edge.target)),omitted_edges:edges.length-valid.length};
}
/** Stable layered layout. Cycles retain their recorded direction; no causal links are inferred. */
export function layoutGraph(nodes: GraphViewNode[], edges: GraphViewEdge[]) {
  const sorted = [...nodes].sort((a,b) => a.id.localeCompare(b.id));
  const ids = new Set(sorted.map(node=>node.id)), incoming = new Map(sorted.map(node=>[node.id,0])), children = new Map(sorted.map(node=>[node.id,[] as string[]]));
  for (const edge of edges) if (ids.has(edge.source)&&ids.has(edge.target)&&edge.source!==edge.target) {
    incoming.set(edge.target,(incoming.get(edge.target)||0)+1); children.get(edge.source)!.push(edge.target);
  }
  const rank = new Map<string,number>(), queue = sorted.filter(node=>incoming.get(node.id)===0).map(node=>node.id);
  for(const id of queue)rank.set(id,0);
  for(let index=0;index<queue.length;index++) {
    const id=queue[index];
    for(const child of [...children.get(id)!].sort()) {
      rank.set(child,Math.max(rank.get(child)||0,(rank.get(id)||0)+1));
      incoming.set(child,incoming.get(child)!-1);if(incoming.get(child)===0)queue.push(child);
    }
  }
  const columns = new Map<number,GraphViewNode[]>();
  for(const node of sorted) {const column=Math.min(6,rank.get(node.id)||0);columns.set(column,[...(columns.get(column)||[]),node]);}
  const maxRows=Math.max(1,...[...columns.values()].map(group=>group.length));
  return sorted.map(node=>{const column=Math.min(6,rank.get(node.id)||0),group=columns.get(column)!;return {id:node.id,position:{x:column*330,y:(group.indexOf(node)+(maxRows-group.length)/2)*148}};});
}
