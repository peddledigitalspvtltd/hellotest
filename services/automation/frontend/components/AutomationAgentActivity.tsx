import { AgentActivityDisclosure } from "@hellotest/ai/agent-activity";
import "./AutomationAgentActivity.css";
import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAutomationActivityStream } from "../hooks/useAutomationActivityStream";
import { mergeAutomationActivity, type AutomationActivity } from "../lib/automationActivityStream";
import { automationQueryKeys } from "../lib/automationQueryKeys";
import { testingApi } from "@hellotest/testing/frontend/api.client";
import type { WorkspaceTransaction, WorkspaceTransactionEvent } from "@hellotest/platform/frontend/src/types";
import { richTextToPlainText } from "@hellotest/platform/frontend/src/platform/components/RichTextEditor";
import { AutomationEngineerWorkspace, type AutomationAgentInitialStep, type AutomationAgentInitialManualStep, type AutomationAgentWorkspaceStep } from "./AutomationEngineerWorkspace";
import { AutomationSourceProposalReview } from "./AutomationSourceProposalReview";
import { AutomationBuildDownloads, type AutomationBuildScript } from "./AutomationBuildDownloads";
import type { AutomationSourceProposal } from "@hellotest/testing/frontend/api.client";
import { useCapabilityAccess } from "@hellotest/platform/frontend/src/platform/hooks/useCapabilityAccess";
import { automationActivityBrowserMetadata, automationActivityFailureReasons, automationActivityForSubmission, automationActivityLiveValidation, automationActivityMilestones, automationActivityPollingDelay, automationActivityStepErrors, mergeAutomationActivityHistory } from "../lib/automationActivityMonitoring";
export type { AutomationAgentInitialStep, AutomationAgentInitialManualStep } from "./AutomationEngineerWorkspace";

export type AutomationAgentActivityRecord=WorkspaceTransaction & {events?:WorkspaceTransactionEvent[];events_has_more?:boolean;events_next_offset?:number;events_total?:number};
type BuildDependency={step_id:string;step_order?:number;reason:string;required_context?:string[];required_parameters?:string[]};
type CaseOutcome={test_case_id:string;source_test_case_id?:string;active_step_id?:string;title?:string;status?:string;code?:string;error_code?:string;failure_stage?:string;browser_http_status?:number;browser_content_type?:string;blocked_steps?:BuildDependency[];generated_step_count?:number;completion_attempts?:number;message?:string;completed_sections?:number;total_sections?:number;saved_sections?:number;pending_step_ids?:string[];retry_safe?:boolean;recovery_action?:string;effect_dispatched?:boolean;outcome_unknown?:boolean;verification?:unknown;artifact_id?:string};
type StepProgress=AutomationAgentWorkspaceStep;
type ActivitySummary=Pick<WorkspaceTransaction,"id"|"project_id"|"app_type_id"|"status"|"description"|"created_at"> & {cancelled?:boolean};
const strings=(value:unknown)=>Array.isArray(value)?value.filter((item):item is string=>typeof item==="string"):[];
export function AutomationAgentActivity({projectId,appTypeId,caseId,caseTitle,initialSteps=[],initialManualSteps=[],initialManualLoading=false,initialParameterValues={},transactionId,submitting=false,onUpdate,onReview,onReviewInputs,onAnswerQuestion,onRetry,onStop,stoppingActivityId,onReviewSource,sourceIntegrationId}: {
 projectId:string;appTypeId:string;caseId?:string;caseTitle?:string;initialSteps?:AutomationAgentInitialStep[];initialManualSteps?:AutomationAgentInitialManualStep[];initialManualLoading?:boolean;initialParameterValues?:Record<string,string>;transactionId?:string;submitting?:boolean;onUpdate?:(activity:AutomationAgentActivityRecord)=>void;onReview?:(caseId:string)=>void;onReviewInputs?:(caseId:string)=>void;onAnswerQuestion?:(guidance:string)=>void;onRetry?:(caseIds:string[])=>void;onStop?:(transactionId:string)=>void;stoppingActivityId?:string;sourceIntegrationId?:string;onReviewSource?:(proposal:AutomationSourceProposal)=>void;
}) {
 const {can}=useCapabilityAccess(projectId);
 const allowed=["automation.view","automation.build","automation.code.view","automation.ai"].every(permission=>can(permission));
 const update=useRef(onUpdate);update.current=onUpdate;
 const [selectedId,setSelectedId]=useState("");
 const [answered,setAnswered]=useState<Record<string,string>>({});
 const [older,setOlder]=useState<{scope:string;items:ActivitySummary[];next:string|null}|null>(null);
 const [historyError,setHistoryError]=useState("");
 const [loadingHistory,setLoadingHistory]=useState(false);
 const scope=`${projectId}:${appTypeId}:${caseId||""}`;
 const client=useQueryClient();
 const streamOwnsProgress=useRef(false);
 const watchedActivity=useRef<{scope:string;id:string}|null>(null);
 const currentKey=automationQueryKeys.activity(projectId,appTypeId,caseId,transactionId);
 const observationStarted=useRef(Date.now());
 useEffect(()=>{observationStarted.current=Date.now();setSelectedId("");setOlder(null);},[scope]);
 useEffect(()=>{observationStarted.current=Date.now();if(transactionId){setSelectedId("");setOlder(null);}},[transactionId]);
 const currentQuery=useQuery({queryKey:currentKey,queryFn:async()=>{
  const activity=transactionId?await testingApi.testCases.automationBuildStatus(transactionId):await testingApi.testCases.automationAgentActivity({app_type_id:appTypeId,test_case_id:caseId});
  if(activity&&(activity.project_id!==projectId||activity.app_type_id!==appTypeId))throw new Error("Agent activity is unavailable in this application.");
  return activity;
 },enabled:Boolean(allowed&&projectId&&appTypeId),retry:false,refetchOnWindowFocus:"always",
 structuralSharing:(previous,next)=>next?mergeAutomationActivity(previous as AutomationActivity|null,next as AutomationActivity):next,
 refetchInterval:state=>streamOwnsProgress.current?false:automationActivityPollingDelay(state.state.data,Boolean(transactionId),observationStarted.current)});
 const watchId=transactionId||currentQuery.data?.id;
 if(watchId)watchedActivity.current={scope,id:watchId};
 const activityStream=useAutomationActivityStream({activityId:watchId||(watchedActivity.current?.scope===scope?watchedActivity.current.id:undefined),enabled:Boolean(allowed&&projectId&&appTypeId),onActivity:activity=>{
  if(activity.project_id!==projectId||activity.app_type_id!==appTypeId)return;
  client.setQueryData(currentKey,activity);
 },onUnavailable:()=>{
  const historyKey=automationQueryKeys.activityHistory(projectId,appTypeId,caseId);
  void client.cancelQueries({queryKey:currentKey,exact:true},{revert:false});
  void client.cancelQueries({queryKey:historyKey,exact:true},{revert:false});
  client.setQueryData(currentKey,null);
  client.setQueryData(historyKey,{items:[],next_cursor:null});
  if(selectedId){const selectedKey=automationQueryKeys.activityRecord(scope,selectedId);void client.cancelQueries({queryKey:selectedKey,exact:true},{revert:false});client.setQueryData(selectedKey,null);}
  setSelectedId("");
  setOlder(null);
 }});
 streamOwnsProgress.current=activityStream.state!=="idle";
 useEffect(()=>{if(allowed&&currentQuery.data)update.current?.(currentQuery.data);},[allowed,currentQuery.data]);
 const historyQuery=useQuery({queryKey:automationQueryKeys.activityHistory(projectId,appTypeId,caseId),queryFn:()=>testingApi.testCases.automationAgentActivities({app_type_id:appTypeId,test_case_id:caseId}),enabled:Boolean(allowed&&projectId&&appTypeId),retry:false,refetchInterval:()=>{const delay=automationActivityPollingDelay(currentQuery.data,Boolean(transactionId),observationStarted.current);return currentQuery.data&&["queued","running","pending"].includes(currentQuery.data.status)&&delay?Math.max(5000,delay):false;}});
 const previousQuery=useQuery({queryKey:automationQueryKeys.activityRecord(scope,selectedId),queryFn:async()=>{const item=await testingApi.testCases.automationBuildStatus(selectedId);if(item.project_id!==projectId||item.app_type_id!==appTypeId)throw new Error("Activity is unavailable in this application.");return item;},enabled:Boolean(allowed&&selectedId&&selectedId!==currentQuery.data?.id),retry:false});
 useEffect(()=>{const resume=()=>{observationStarted.current=Date.now();};window.addEventListener("focus",resume);return()=>window.removeEventListener("focus",resume);},[]);
 const viewingHistory=Boolean(selectedId&&selectedId!==currentQuery.data?.id);
 const query=viewingHistory?previousQuery:currentQuery;
 if(!allowed)return <p className="automation-agent-access-message">Automation view, build, AI and source permissions are required to view this Build Agent workspace.</p>;
 if(!currentQuery.data&&!currentQuery.isError&&!activityStream.error&&!selectedId&&!initialSteps.length&&!initialManualSteps.length&&!initialManualLoading&&!caseTitle)return null;
 const awaitingSubmission=submitting&&!viewingHistory;
 const activity=automationActivityForSubmission(query.data,submitting,viewingHistory);
 const metadata=automationActivityBrowserMetadata(activity?.metadata||{},activity?.events||[]);
 const outcomes=(Array.isArray(metadata.case_outcomes)?metadata.case_outcomes:[]) as CaseOutcome[];
 const liveBlockers=automationActivityLiveValidation(metadata,activity?.events||[],caseId);
 const liveBlockersByCase=Object.fromEntries(liveBlockers.map(blocker=>[blocker.caseId,blocker]));
 const stepErrors=automationActivityStepErrors(metadata,activity?.events||[]);
 const verificationMap={...Object.fromEntries(outcomes.filter(outcome=>outcome.verification).map(outcome=>[outcome.test_case_id,outcome.verification])),
  ...(metadata.verification_by_case&&typeof metadata.verification_by_case==='object'?metadata.verification_by_case as Record<string,unknown>:{})};
 const verifications=Object.entries(verificationMap).filter(([id])=>!caseId||id===caseId||outcomes.some(outcome=>outcome.test_case_id===id&&outcome.source_test_case_id===caseId)||Array.isArray(metadata.manual_step_progress)&&metadata.manual_step_progress.some((row:unknown)=>Boolean(row&&typeof row==='object'&&(row as Record<string,unknown>).test_case_id===id&&(row as Record<string,unknown>).manual_test_case_id===caseId))).map(([id,value])=>({id,value:value&&typeof value==='object'?value as Record<string,unknown>:{}})).filter(({value})=>['running','passed','failed','blocked','inconclusive'].includes(String(value.status)));

 const dependencies=outcomes.flatMap(item=>(Array.isArray(item.blocked_steps)?item.blocked_steps:[]).map(blocker=>({...blocker,test_case_id:item.test_case_id}))).filter(item=>item&&typeof item.reason==="string"&&!stepErrors.some(error=>error.test_case_id===item.test_case_id&&error.step_id===item.step_id));
 const needsContext=outcomes.some(item=>item.code==="AUTOMATION_DEPENDENCY_MISSING");
 const steps=(Array.isArray(metadata.step_progress)?metadata.step_progress:[]) as StepProgress[];
 const manualSteps=(Array.isArray(metadata.manual_step_progress)?metadata.manual_step_progress:[]) as StepProgress[];
 const milestones=automationActivityMilestones(metadata,activity?.events||[],caseId);
 const scripts:AutomationBuildScript[]=outcomes.flatMap(item=>item.status==="generated"&&typeof item.artifact_id==="string"&&item.artifact_id
  && (!caseId||item.test_case_id===caseId||item.source_test_case_id===caseId||manualSteps.some(row=>row.test_case_id===item.test_case_id&&row.manual_test_case_id===caseId))
  ? [{test_case_id:item.test_case_id,title:item.title,artifact_id:item.artifact_id}] : []);
 const buildDataArtifacts=metadata.build_data_artifacts&&typeof metadata.build_data_artifacts==="object"&&!Array.isArray(metadata.build_data_artifacts)?metadata.build_data_artifacts as Record<string,string>:undefined;
 const historyItems=mergeAutomationActivityHistory<ActivitySummary>([currentQuery.data],Array.isArray(historyQuery.data?.items)?historyQuery.data.items:[],older?.scope===scope?older.items:[]);
 const historyCursor=older?.scope===scope?older.next:historyQuery.data?.next_cursor;
 const loadHistory=async()=>{if(!historyCursor||loadingHistory)return;setLoadingHistory(true);setHistoryError("");try{const response=await testingApi.testCases.automationAgentActivities({app_type_id:appTypeId,test_case_id:caseId,cursor:historyCursor});setOlder({scope,items:[...(older?.scope===scope?older.items:[]),...response.items],next:response.next_cursor});}catch(error){setHistoryError(error instanceof Error?error.message:"Activity history could not be loaded.");}finally{setLoadingHistory(false);}};
 const manualCoverageMissing=(item?:CaseOutcome)=>item?.recovery_action==="review_manual_coverage"
  || [item?.code,item?.error_code].includes("AUTOMATION_MANUAL_COVERAGE_INCOMPLETE");
 const cannotRetry=(item:CaseOutcome)=>item.retry_safe===false||item.effect_dispatched===true||item.outcome_unknown===true||Number(item.saved_sections)>0
  ||manualCoverageMissing(item)||["inspect_application","review_retained_evidence"].includes(item.recovery_action||"")||[item.code,item.error_code].includes("AUTOMATION_UPSTREAM_ACTION_OUTCOME_UNCONFIRMED");
 const retryIds=strings(metadata.retry_test_case_ids).filter(id=>!outcomes.some(item=>(item.test_case_id===id||item.source_test_case_id===id)&&cannotRetry(item)));
 const stopped=metadata.cancelled===true;
 const generatorActivity=activity?.action==="automation_generator_run"||activity?.action==="batch_case_automation_build"&&metadata.agent_activity===true;
 const canStop=Boolean(onStop&&!viewingHistory&&!stopped&&activity&&["queued","running"].includes(activity.status)&&generatorActivity);
 const working=!stopped&&(awaitingSubmission||Boolean(activity&&["queued","running","pending"].includes(activity.status)));
 const incomplete=!stopped&&(activity?.status==="failed"||metadata.outcome_status==="incomplete");
 const partial=!stopped&&(metadata.outcome_status==="partial"||Boolean(activity?.status==="completed"&&(Number(metadata.failed)>0||Number(metadata.skipped)>0)));
 const draftNeedsReview=activity?.status==="completed"&&!stopped&&(liveBlockers.length>0||!caseId&&metadata.outcome_status==="draft_needs_review");
 const failureReasons=!working&&(incomplete||partial)?automationActivityFailureReasons(metadata,caseId,stepErrors):[];
 const failedCase=outcomes.find(item=>(!caseId||item.test_case_id===caseId||item.source_test_case_id===caseId||manualSteps.some(step=>step.manual_test_case_id===caseId&&step.test_case_id===item.test_case_id))&&Boolean(item.failure_stage||item.error_code||item.code));
 const savedSections=Number(failedCase?.saved_sections)||0;
 const remainingSections=Array.isArray(failedCase?.pending_step_ids)?failedCase.pending_step_ids.length:Math.max(0,(Number(failedCase?.total_sections)||0)-savedSections);
 const needsReconciliation=failedCase?.recovery_action==="inspect_application"||failedCase?.outcome_unknown===true||failedCase?.error_code==="AUTOMATION_UPSTREAM_ACTION_OUTCOME_UNCONFIRMED"||failedCase?.code==="AUTOMATION_UPSTREAM_ACTION_OUTCOME_UNCONFIRMED";
 const checkpointLabel=needsReconciliation?"Browser result needs review":savedSections?"Partially generated":"";
 const browserSetupFailed=failedCase?.failure_stage==="browser_startup"||["AUTOMATION_BROWSER_STARTUP_FAILED","AUTOMATION_BROWSER_INSPECTION_FAILED","AUTOMATION_BROWSER_BOOTSTRAP_OUTCOME_UNKNOWN"].includes(failedCase?.error_code||failedCase?.code||"")||failureReasons.includes("Browser could not start before generation. Check Test Engine and retry.");
 const missingCoverage=manualCoverageMissing(failedCase);
 const failureTitle=missingCoverage?"Plan does not cover the linked manual steps":savedSections?`${savedSections} section${savedSections===1?"":"s"} saved${remainingSections?` · ${remainingSections} pending`:""}`:needsReconciliation?"The last browser action needs review":browserSetupFailed?"Browser setup could not finish":failedCase?.failure_stage==="browser"?"Browser interaction could not finish":failedCase?.failure_stage==="save"?"Generated instructions could not be saved":failedCase?.failure_stage==="context"?"Required context could not be loaded":failedCase?.failure_stage==="model"?"The model could not complete the build":"The build could not finish";
 const failureNextStep=missingCoverage?"Align the Plan’s actions and expected results with the linked manual steps before building again."
  :needsReconciliation?"Inspect the application to determine whether the last action changed it before starting another build."
  :failedCase?.effect_dispatched?"Review the browser evidence and reset the test fixture before starting a new build."
   :failedCase?.recovery_action==="review_retained_evidence"?"Review the saved sections and the failed step before starting another build."
    :browserSetupFailed?"Restore the browser connection or correct the Start URL, then retry."
     :failedCase?.failure_stage==="browser"?"Review the latest browser evidence and correct the failed step before retrying."
      :"Review the relevant model response or correct the issue before retrying.";
 const stepFailurePhase=stepErrors.some(error=>!error.resolved_at&&error.phase===metadata.current_phase);
 const phaseMessage=stopped?"Build stopped. Saved sections and evidence retained.":awaitingSubmission?"Submitting the build request. Waiting for its queued activity receipt.":working&&!stepFailurePhase&&typeof metadata.phase_message==="string"?richTextToPlainText(metadata.phase_message).slice(0,600):"";
 const refreshActivity=()=>{observationStarted.current=Date.now();if(activityStream.state==="unavailable")activityStream.reconnect();void currentQuery.refetch();void historyQuery.refetch();if(viewingHistory)void previousQuery.refetch();};
 const published=verifications.some(({value})=>value.status==="failed")?"Saved · Verification failed"
  :verifications.some(({value})=>["blocked","inconclusive"].includes(String(value.status)))?"Saved · Verification needs review"
   :metadata.verification_status==="unverified"?"Saved · Awaiting verification":"Instructions generated";
 const label=awaitingSubmission?"Submitting build":query.isPending?"Loading activity":query.isError?"Progress unavailable":!activity?"Ready to develop":stopped?"Stopped":working?activity?.status==="queued"?"Queued":"Developing":checkpointLabel|| (needsContext?"Needs context":incomplete?"Incomplete":partial?"Partially generated":draftNeedsReview?"Draft needs review":published);
 const historyFailure=historyError||(historyQuery.isError?"Previous activities are temporarily unavailable.":"");
 return <div className="automation-agent-activity-list">
  {historyItems.length||historyCursor||historyFailure?<div className="automation-agent-history-toolbar">
   {historyItems.length?<label><span>Activity history</span><select aria-label="Activity history" value={selectedId||activity?.id||""} onChange={event=>setSelectedId(event.target.value)}>{!selectedId&&!activity?<option value="">Select an activity</option>:null}{historyItems.map((item,index)=><option key={item.id} value={item.id}>{index===0?"Latest · ":""}{item.created_at?new Date(item.created_at).toLocaleString():"Undated activity"} · {item.cancelled||item.id===activity?.id&&stopped?"Stopped":item.status}</option>)}</select></label>:null}
   {historyCursor?<button className="ghost-button compact" type="button" disabled={loadingHistory} onClick={()=>void loadHistory()}>{loadingHistory?"Loading…":"Load older activities"}</button>:null}
   {historyFailure?<small role="status">{historyFailure}</small>:null}
  </div>:null}
  <section key={activity?.id||"unavailable"} className="automation-agent-activity" data-status={stopped?"cancelled":incomplete?"incomplete":partial?"partial":working?"working":draftNeedsReview?"draft":"generated"} aria-label="Automation Build Agent activity">
  <header className="automation-agent-activity-header"><span className="automation-agent-activity-identity"><strong>Build activity</strong></span><div className="automation-agent-activity-actions"><button className="ghost-button compact" type="button" disabled={query.isFetching} onClick={refreshActivity}>Refresh activity</button>{canStop?<button className="ghost-button compact" type="button" disabled={Boolean(stoppingActivityId)} onClick={()=>activity&&onStop?.(activity.id)}>{stoppingActivityId===activity?.id?"Stopping…":"Stop build"}</button>:null}{!stopped&&!working&&retryIds.length&&onRetry?<button className="ghost-button compact" type="button" onClick={()=>onRetry(retryIds)}>Retry {retryIds.length} unfinished case{retryIds.length===1?"":"s"}</button>:null}<span className="automation-agent-activity-status" role="status">{working?<span className="automation-live-dot"/>:null}{label}</span></div></header>
  <div className="automation-agent-activity-body">
   <AgentActivityDisclosure projectId={projectId} appTypeId={appTypeId} system="automation" initialSourceRunId={activity?.id} renderDetail={item => <p>Automation build receipt <code>{item.source_run_id}</code>. Source proposals and execution evidence remain available in the case’s build activity.</p>} />
   {activityStream.error?<p role="alert">Activity is unavailable under the current session. Refresh after access is restored.</p>:working&&!viewingHistory?<p className="muted" role="status">{activityStream.connected?activityStream.resumed?"Live activity updates resumed":"Live activity updates":activityStream.state==="polling"?"Reconnecting to live updates; checking saved activity.":"Connecting to live activity…"}</p>:null}
   {activity&&caseId?<AutomationSourceProposalReview key={`${scope}:${activity.id}`} projectId={projectId} testCaseId={caseId} transactionId={activity.id} steps={initialSteps} history={historyItems} integrationId={sourceIntegrationId} working={working||viewingHistory} initialStepId={stepErrors.find(error=>!error.resolved_at)?.step_id||steps.find(step=>step.status==="needs_attention")?.step_id} onReview={onReviewSource}/>:null}
   {verifications.map(({id,value})=><section key={id} aria-label="Generated test verification" className="automation-agent-verification" data-status={stopped&&value.status==='running'?'cancelled':String(value.status)}><strong>{stopped&&value.status==='running'?'Verification stopped':value.status==='passed'?'Isolated run passed':value.status==='running'?'Verifying saved instructions':value.status==='inconclusive'?'Isolated run inconclusive':value.status==='blocked'?'Verification needs review':'Isolated run did not pass'}</strong><p>{stopped&&value.status==='running'?'Build stopped. Saved sections and evidence retained.':typeof value.message==='string'?richTextToPlainText(value.message):''}</p>{typeof value.source_fingerprint==='string'?<small>Saved source {value.source_fingerprint.slice(0,12)}{typeof value.verification_id==="string"?` · Run ${value.verification_id}`:""} · {Number(value.attempts)||0} run(s) · {Number(value.repair_count)||0} locator repair(s). Later Plan edits require a new run.</small>:null}</section>)}
   {phaseMessage?<p className="automation-agent-live-progress" role="status">{phaseMessage}</p>:null}
   {milestones.length?<details className="automation-agent-milestones"><summary>Build milestones</summary><ol>{milestones.map(({id,label})=><li key={id}>{label}</li>)}</ol></details>:null}
   {activity&&scripts.length&&can("transaction.artifact.download")?<AutomationBuildDownloads key={`${scope}:${activity.id}`} activityId={activity.id} scripts={scripts}/>:null}
   {draftNeedsReview ? liveBlockers.map(blocker => {
    const runtimeDependency=blocker.kind==="runtime_dependency";
    const needsInputs=blocker.requiredParameters.length>0&&!runtimeDependency;
    const openInputs=needsInputs&&can("data.view")&&onReviewInputs;
    return <section key={blocker.caseId} className="automation-agent-draft" aria-label="Browser validation stopped">
      <strong>{caseId ? "Browser validation stopped" : outcomes.find(item=>item.test_case_id===blocker.caseId)?.title||"Automation case"}{blocker.stepOrder ? ` · section ${blocker.stepOrder}` : ""}</strong>
      {blocker.reason ? <p>{richTextToPlainText(blocker.reason)}</p> : null}
      <p>{runtimeDependency ? "Run the complete saved plan to capture the earlier API response and verify this section." : needsInputs ? "Supply the required test data, then run the saved plan to verify the draft." : "Review the saved plan and resolve the blocker before running it."}</p>
      {blocker.questions.length ? <div className="automation-agent-draft-questions" role="group" aria-label="Questions from the build agent">
        {blocker.questions.map(item => {
          const key=`${activity?.id||""}:${blocker.caseId}:${item.id}`;
          return <div key={key}><p>{richTextToPlainText(item.question)}</p>
            {answered[key] ? <p className="muted" role="status">Added to Additional guidance: “{answered[key]}”. Build again to apply it.</p>
              : item.options.length && onAnswerQuestion ? <div className="automation-agent-draft-actions">{item.options.map(option=><button key={option.label} className="ghost-button compact" type="button"
                onClick={()=>{onAnswerQuestion(`${blocker.stepOrder?`Section ${blocker.stepOrder}: `:""}${item.question} Answer: ${option.label}.`);setAnswered(current=>({...current,[key]:option.label}));}}>{option.label}</button>)}</div> : null}
          </div>;
        })}
      </div> : null}
      {can("data.view") && blocker.requiredParameters.length ? <div className="automation-agent-draft-parameters" aria-label={runtimeDependency?"Earlier response captures":"Required test data"}>{blocker.requiredParameters.map(token=><code key={token}>{token}</code>)}</div> : null}
      {onReview || openInputs ? <div className="automation-agent-draft-actions">
        {onReview ? <button className="ghost-button compact" type="button" onClick={()=>onReview(blocker.caseId)}>Review saved plan</button> : null}
        {openInputs ? <button className="ghost-button compact" type="button" onClick={()=>openInputs(blocker.caseId)}>Open Test Data</button> : null}
      </div> : null}
    </section>;
   }) : null}
   {failureReasons.length?<div className="automation-agent-failure" role="alert" aria-label="Build failure"><strong>{failureTitle}</strong>{failureReasons.map(reason=><p key={reason}>{richTextToPlainText(reason)}</p>)}{browserSetupFailed && failedCase?.browser_http_status ? <p className="muted">Browser connection · HTTP {failedCase.browser_http_status}{failedCase.browser_content_type ? ` · ${failedCase.browser_content_type}` : ""}</p> : null}<p>{failureNextStep}</p>{(savedSections||missingCoverage)&&onReview&&failedCase?<button className="ghost-button compact" type="button" onClick={()=>onReview(failedCase.test_case_id)}>{missingCoverage?"Review Plan":"Review saved sections"}</button>:null}</div>:null}
   {query.isError&&!awaitingSubmission?<div role="alert"><p>{query.error.message}</p><button className="ghost-button compact" type="button" onClick={()=>void query.refetch()}>Retry progress</button></div>:null}
   {activity?<>
    {dependencies.length?<details className="automation-agent-dependencies" aria-label="Required automation context"><summary>Context needed to complete this case</summary><p>Configure the required sources or parameters, then retry. Existing instructions are retained.</p><ul>{dependencies.map((item,index)=><li key={`${item.step_id}:${index}`}><strong>Section {item.step_order||steps.find(step=>step.step_id===item.step_id)?.step_order||index+1}</strong><p>{richTextToPlainText(item.reason)}</p>{strings(item.required_context).length?<p><strong>Required context: </strong>{strings(item.required_context).join("; ")}</p>:null}{strings(item.required_parameters).length?<p><strong>Required parameters: </strong>{strings(item.required_parameters).join(", ")}</p>:null}</li>)}</ul></details>:null}
    <AutomationEngineerWorkspace key={`${scope}:${activity?.id||"idle"}`} projectId={projectId} appTypeId={appTypeId} activityId={activity?.id} caseId={caseId} caseTitle={caseTitle} initialSteps={viewingHistory?[]:initialSteps} initialManualSteps={viewingHistory?[]:initialManualSteps} initialManualLoading={!viewingHistory&&initialManualLoading} steps={steps} manualSteps={manualSteps} cases={outcomes} application={metadata.workspace_application} buildDataArtifacts={buildDataArtifacts} verificationByCase={verificationMap} liveBlockersByCase={liveBlockersByCase} onReviewInputs={onReviewInputs} stepErrors={stepErrors} buildStartupFailureCaseId={browserSetupFailed ? failedCase?.test_case_id || caseId : undefined} progressionPolicy={typeof metadata.progression_policy==="string"?metadata.progression_policy:undefined} historical={viewingHistory} stopped={stopped} working={working} incomplete={incomplete}/>
   </>:<AutomationEngineerWorkspace key={`${scope}:idle`} projectId={projectId} appTypeId={appTypeId} caseId={caseId} caseTitle={caseTitle} initialSteps={initialSteps} initialManualSteps={initialManualSteps} initialManualLoading={initialManualLoading} initialParameterValues={initialParameterValues} steps={[]} manualSteps={[]} cases={[]} working={awaitingSubmission} incomplete={false}/>}
  </div>
 </section></div>;
}
