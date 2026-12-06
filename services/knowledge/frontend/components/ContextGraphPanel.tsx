import { useEffect, useState, type FormEvent } from 'react';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { IconClock, IconHistory, IconInfoCircle, IconRefresh, IconRoute } from '@tabler/icons-react';
import { knowledgeApi, type ContextGraphHealth } from '../api.client';
import { graphDate, graphLabel, summarizeContextGraph } from '../lib/knowledgeGraphView';
import { KnowledgeGraphExplorer } from './KnowledgeGraphExplorer';
const message=(error:unknown)=>error instanceof Error?error.message:'Recorded context could not be loaded.';
type Props={projectId:string;appTypeId?:string;initialTraceId?:string;onOpenSource:(id:string,revisionId?:string)=>void};
export function ContextGraphPanel({projectId,appTypeId,initialTraceId='',onOpenSource}:Props) {
  const [traceId,setTraceId]=useState(initialTraceId),[featureId,setFeatureId]=useState(''),[knownFeatures,setKnownFeatures]=useState<string[]>([]),[from,setFrom]=useState(''),[to,setTo]=useState(''),[dateError,setDateError]=useState(''),[range,setRange]=useState<{from?:string;to?:string}>({});
  useEffect(()=>{setTraceId(initialTraceId);setFeatureId('');setKnownFeatures([]);},[projectId,appTypeId,initialTraceId]);
  const traces=useInfiniteQuery({queryKey:['knowledge-context-graph-traces',projectId,appTypeId,featureId,range],initialPageParam:'',queryFn:({pageParam,signal})=>knowledgeApi.knowledgeRepo.contextGraph.list(projectId,{...range,...(appTypeId?{app_type_id:appTypeId}:{}),...(featureId?{feature_id:featureId}:{}),limit:20,...(pageParam?{cursor:pageParam}:{})},{signal}),getNextPageParam:last=>last.next_cursor||undefined});
  const health=useQuery({queryKey:['knowledge-context-health',projectId,appTypeId],queryFn:({signal})=>knowledgeApi.knowledgeRepo.contextGraph.health(projectId,{...(appTypeId?{app_type_id:appTypeId}:{}),days:30},{signal}),staleTime:60_000});
  const items=[...new Map((traces.data?.pages.flatMap(page=>page.items)||[]).map(item=>[item.trace_id||item.id,item])).values()];
  const listedTrace=items.find(item=>(item.trace_id||item.id)===traceId);
  // A chatbot link identifies an exact private trace, which may be older than
  // the loaded history page. The explore endpoint independently reauthorizes
  // that identity; never replace an inaccessible linked task with another one.
  const linkedTrace=Boolean(initialTraceId&&traceId===initialTraceId);
  useEffect(()=>{const features=traces.data?.pages.flatMap(page=>page.items.map(item=>item.feature_id))||[];setKnownFeatures(previous=>features.some(id=>!previous.includes(id))?[...new Set([...previous,...features])].sort():previous);},[traces.data]);
  useEffect(()=>{if(!traceId&&items.length)setTraceId(items[0].trace_id||items[0].id);},[items,traceId]);
  const graph=useQuery({queryKey:['knowledge-context-graph',projectId,appTypeId,traceId],queryFn:({signal})=>knowledgeApi.knowledgeRepo.contextGraph.explore(projectId,traceId,appTypeId,{signal}),enabled:Boolean(listedTrace||linkedTrace),retry:false});
  const selectedTrace=listedTrace||(linkedTrace&&graph.data&&(graph.data.trace.trace_id||graph.data.trace.id)===traceId?graph.data.trace:undefined);
  const choices=selectedTrace&&!listedTrace?[selectedTrace,...items]:items;
  const applyRange=(event:FormEvent)=>{
    event.preventDefault();const fromDate=from?new Date(from):null,toDate=to?new Date(to):null;
    if(fromDate&&Number.isNaN(fromDate.valueOf())||toDate&&Number.isNaN(toDate.valueOf())||fromDate&&toDate&&fromDate>toDate){setDateError('Choose a valid recorded-time range with the end after the start.');return;}
    setDateError('');setTraceId('');setRange({...fromDate?{from:fromDate.toISOString()}:{},...toDate?{to:toDate.toISOString()}:{}});
  };
  const [preset,setPreset]=useState('all');
  const pickPreset=(key:string,hours:number|null)=>{setPreset(key);setFrom('');setTo('');setDateError('');setTraceId('');setRange(hours?{from:new Date(Date.now()-hours*3_600_000).toISOString()}:{});};
  const healthData:ContextGraphHealth|undefined=health.data;
  const compactCount=(value?:number)=>Number(value||0).toLocaleString();
  const citationRate=healthData?.observations.citation_observation_rate;
  return <div className="knowledge-context-graph">
    <div className="knowledge-context-intro"><span className="knowledge-context-intro-icon"><IconHistory size={22}/></span><div><strong>The evidence trail of one AI answer</strong><p>When an AI feature answers you, HelloTest first looks up evidence in your project. This view shows, for one such task, what it looked up and where each piece came from. It records what the application observed; it does not judge whether the answer was right.</p>
      <ol className="knowledge-context-steps" aria-label="How to read a context graph"><li><b>1</b> The AI task</li><li><b>2</b> Evidence given to the AI</li><li><b>3</b> The records it came from</li><li><b>4</b> What happened next</li></ol></div></div>
    <form className="knowledge-context-controls" onSubmit={applyRange}>
      <label className="knowledge-context-trace-choice">AI task<select aria-label="Recorded AI context" value={traceId} onChange={event=>setTraceId(event.target.value)} disabled={!choices.length}><option value="">{traces.isPending?'Loading recorded tasks…':'Choose an AI task'}</option>{linkedTrace&&!selectedTrace?<option value={traceId}>{graph.isFetching?'Loading linked task…':'Linked task unavailable'}</option>:null}{choices.map(item=><option key={item.trace_id||item.id} value={item.trace_id||item.id}>{graphLabel(item.feature_id.replace(/^ai\./,''))} · {graphDate(item.recorded_at)} · {item.evidence_count??0} {item.evidence_count===1?'passage':'passages'}</option>)}</select></label>
      <label>Which AI feature<select aria-label="Filter recorded AI feature" value={featureId} onChange={event=>{setTraceId('');setFeatureId(event.target.value);}}><option value="">All recorded features</option>{knownFeatures.map(id=><option key={id} value={id}>{graphLabel(id.replace(/^ai\./,''))}</option>)}</select></label>
      <div className="knowledge-context-presets" role="group" aria-label="When it was recorded">{[['all','Any time',null],['day','Last 24 hours',24],['week','Last 7 days',168],['month','Last 30 days',720]].map(([key,text,hours])=><button key={key as string} type="button" aria-pressed={preset===key} onClick={()=>pickPreset(key as string,hours as number|null)}>{text}</button>)}</div>
      <button type="button" className="ghost-button knowledge-context-refresh" aria-label="Refresh recorded context" title="Refresh recorded context" onClick={()=>{void traces.refetch();if(traceId)void graph.refetch();}}><IconRefresh size={17}/></button>
      <details className="knowledge-context-custom"><summary>Pick exact dates</summary><label>From<input aria-label="Context recorded from" type="datetime-local" value={from} onChange={event=>setFrom(event.target.value)}/></label><label>Until<input aria-label="Context recorded until" type="datetime-local" value={to} onChange={event=>setTo(event.target.value)}/></label><button type="submit" className="ghost-button" onClick={()=>setPreset('custom')}>Apply dates</button></details>
    </form>
    {dateError?<p role="alert" className="knowledge-graph-notice">{dateError}</p>:null}
    {traces.error?<div className="knowledge-graph-notice is-error" role="alert"><p>{message(traces.error)}</p><button type="button" className="ghost-button compact" onClick={()=>void traces.refetch()}>Retry recorded context</button></div>:null}
    {traces.hasNextPage?<button type="button" className="ghost-button compact knowledge-context-load-more" disabled={traces.isFetchingNextPage} onClick={()=>void traces.fetchNextPage()}>{traces.isFetchingNextPage?'Loading more…':'Load more recorded tasks'}</button>:null}
    {!traces.isPending&&!traces.error&&!items.length&&!linkedTrace?<div className="knowledge-map-start-state"><span><IconRoute size={32} stroke={1.3}/></span><h4>No recorded context in this view</h4><p>{range.from||range.to?'Widen the date range to find another recorded task.':'Context appears after an authorized AI task retrieves project evidence. Knowledge graph connections remain available in the other view.'}</p><small>Only your permitted, retained traces are shown. Missing decisions or approvals are never inferred.</small></div>:null}
    {graph.isFetching&&traceId?<div className="knowledge-map-loading" role="status"><IconRefresh size={18}/>Loading the recorded task and its source evidence…</div>:null}
    {graph.error?<div className="knowledge-graph-notice is-error" role="alert"><p>{message(graph.error)}</p><button type="button" className="ghost-button compact" onClick={()=>void graph.refetch()}>Retry context graph</button></div>:null}
    {graph.data&&selectedTrace&&!graph.error?<>
      <div className="knowledge-map-stats"><div><span>Recorded task</span><strong>{graphLabel(graph.data.trace.feature_id.replace(/^ai\./,''))}</strong><small><IconClock size={12}/>{graphDate(graph.data.trace.recorded_at)}</small></div><div><span>Connected records</span><strong>{graph.data.nodes.length}</strong><small>Permitted nodes in this trace</small></div><div><span>Recorded relationships</span><strong>{graph.data.edges.length}</strong><small>Observed lineage, not inferred causality</small></div></div>
      <p className="knowledge-context-summary" role="status">{summarizeContextGraph(graph.data.nodes)}</p>
      {graph.data.limitations.partial?<div className="knowledge-graph-notice" role="status"><IconInfoCircle size={17}/><span>This trace is a partial view. Some evidence is inaccessible, no longer current, or outside the returned bounds.</span></div>:null}
      {(graph.data.limitations.gaps||[]).map((gap,index)=><p className="knowledge-graph-gap" key={index}>{gap}</p>)}
      {typeof graph.data.limitations.model_input_limitation==='string'?<p className="knowledge-graph-gap">{graph.data.limitations.model_input_limitation}</p>:null}
      <KnowledgeGraphExplorer nodes={graph.data.nodes} edges={graph.data.edges} evidence={graph.data.evidence} mode="context" graphKey={traceId} onOpenSource={onOpenSource} timeline={graph.data.timeline}/>
    </>:null}
    <details className="knowledge-context-health-fold"><summary>Evidence health across the team · last 30 days</summary>
    <section className="knowledge-context-health" aria-labelledby="knowledge-context-health-title">
      <div className="knowledge-context-health-heading"><div><span>OBSERVED USAGE</span><h4 id="knowledge-context-health-title">Evidence health · last 30 days</h4><p>De-identified context activity, measured from currently permitted evidence.</p></div><button type="button" className="ghost-button compact" onClick={()=>void health.refetch()} disabled={health.isFetching} aria-label="Refresh context health">{health.isFetching?'Refreshing…':'Refresh'}</button></div>
      {health.isError?<div className="knowledge-context-health-empty" role="alert">Context health could not be loaded. <button className="ghost-button compact" type="button" onClick={()=>void health.refetch()}>Retry</button></div>:null}
      {health.isPending?<p className="knowledge-context-health-empty" role="status">Calculating recent context health…</p>:null}
      {healthData&&!healthData.observations.cohort_available?<p className="knowledge-context-health-empty" role="status">Aggregates are hidden until at least five distinct workspace members are represented. Individual prompts and activity are never shown here.</p>:null}
      {healthData?.observations.cohort_available?<>
        <div className="knowledge-context-health-metrics"><div><span>Recorded tasks</span><strong>{compactCount(healthData.observations.trace_count)}</strong></div><div><span>Evidence selected</span><strong>{compactCount(healthData.observations.selected_evidence_count)}</strong></div><div><span>Submitted to synthesis</span><strong>{compactCount(healthData.observations.submitted_evidence_count)}</strong></div><div><span>Cited in saved answers</span><strong>{compactCount(healthData.observations.cited_evidence_count)}</strong></div><div><span>Citation observation rate</span><strong>{citationRate==null?'—':`${Math.round(citationRate*100)}%`}</strong></div></div>
        <div className="knowledge-context-health-breakdown">{healthData.query_classes.length?<div><strong>By question class</strong>{healthData.query_classes.slice(0,5).map(item=><p key={item.query_class}><span>{graphLabel(item.query_class)}</span><b>{compactCount(item.trace_count)}</b></p>)}</div>:null}{healthData.sources.length?<div><strong>By permitted source</strong>{healthData.sources.slice(0,5).map(item=><p key={item.source_id||item.source_kind}><span>{item.source_title}</span><b>{compactCount(item.selected_evidence_count)}</b></p>)}</div>:null}</div>
        <small className="knowledge-context-health-note">These are recorded application events. They do not verify provider receipt, answer correctness, or causal support.{healthData.observations.partial?' The scan reached its bound.':''}</small>
      </>:null}
    </section>
    </details>
  </div>;
}
