import { useQuery } from "@tanstack/react-query";
import { IconArrowRight, IconClock, IconHourglass, IconLink, IconRefresh } from "@tabler/icons-react";
import { knowledgeApi } from "../api.client";
import { graphCoverageNote, graphDate, graphKindLabel, graphKindPlural, graphRelationPlain, groupHubs } from "../lib/knowledgeGraphView";
import "./KnowledgeGraphOverview.css";

type Props = {
  projectId: string;
  appTypeId?: string;
  /** Opens the graph around one record. */
  onStart: (nodeId: string, title: string) => void;
  /** The record the graph is currently built around, if any. */
  activeId?: string;
};

const everyLabel = (ms: number) => {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return `${Math.max(1, Math.round(ms / 1000))} seconds`;
  if (minutes < 60) return `${minutes} ${minutes === 1 ? "minute" : "minutes"}`;
  const hours = Math.round(minutes / 60);
  return `${hours} ${hours === 1 ? "hour" : "hours"}`;
};

/**
 * The page a person sees before choosing anything. It says what the Knowledge graph is, what is in this project's graph, how
 * its records connect, how fresh it is, and offers the best-connected records as one-click starting points.
 */
export function KnowledgeGraphOverview({ projectId, appTypeId, onStart, activeId }: Props) {
  const overview = useQuery({
    queryKey: ["knowledge-graph-overview", projectId, appTypeId || ""],
    queryFn: ({ signal }) => knowledgeApi.knowledgeRepo.graph.overview(projectId, appTypeId, { signal }),
    staleTime: 30_000,
    refetchInterval: 60_000
  });
  const data = overview.data;
  if (overview.isPending) return <p className="knowledge-overview-status" role="status">Summarizing what your graph contains…</p>;
  if (overview.isError || !data) {
    return <p className="knowledge-overview-status" role="alert">The graph summary could not be loaded. <button className="ghost-button compact" type="button" onClick={() => void overview.refetch()}>Retry</button></p>;
  }
  const groups = groupHubs(data.hubs);
  const refresh = data.refresh;
  return (
    <section className="knowledge-overview" aria-label="What the Knowledge graph contains">
      <div className="knowledge-overview-explain">
        <strong>How your project records connect</strong>
        <p>
          Each dot is a record HelloTest has indexed. Each arrow is a link that exists in your project and is backed by the exact text that shows it, for example a Test Case that
          covers a Story, or a Defect found in a Test Run.
        </p>
        <ol className="knowledge-overview-chain" aria-label="Typical chain of links">
          <li>Story</li><IconArrowRight size={13} aria-hidden="true" /><li>Test Case</li><IconArrowRight size={13} aria-hidden="true" /><li>Test Run</li><IconArrowRight size={13} aria-hidden="true" /><li>Defect</li>
        </ol>
      </div>
      <div className="knowledge-overview-stats">
        <div><span>Records in the graph</span><strong>{data.total_records.toLocaleString()}</strong><small>{graphCoverageNote(data.total_records, data.connected_records)}</small></div>
        <div><span>Links between them</span><strong>{data.total_relationships.toLocaleString()}</strong><small>Each one is backed by source text</small></div>
        <div><span>Links still waiting</span><strong>{data.waiting_links.toLocaleString()}</strong><small>{data.waiting_links ? "Their other record is not indexed yet; they connect on their own once it is." : "Nothing is waiting."}</small></div>
      </div>
      <div className="knowledge-overview-columns">
        <div>
          <h4>What is in it</h4>
          {data.records.length ? <ul className="knowledge-overview-kinds">{data.records.map(item => <li key={item.kind} data-kind={item.kind}><i /><span>{graphKindPlural(item.kind)}</span><b>{item.count.toLocaleString()}</b></li>)}</ul> : <p>No records are indexed yet. Records from this project are added automatically.</p>}
        </div>
        <div>
          <h4>How they connect</h4>
          {data.relationships.length ? <ul className="knowledge-overview-links">{data.relationships.map(item => <li key={item.type}><IconLink size={13} aria-hidden="true" /><span>{graphRelationPlain(item.type)}</span><b>{item.count.toLocaleString()}</b></li>)}</ul> : <p>No links have been found yet.</p>}
        </div>
      </div>
      {refresh ? (
        <p className="knowledge-overview-fresh" role="status">
          <IconRefresh size={14} aria-hidden="true" />
          {refresh.enabled ? `Updated automatically every ${everyLabel(refresh.interval_ms)}.` : "Automatic updates are paused for this project."}
          {refresh.last_completed_at ? <> <IconClock size={13} aria-hidden="true" /> Last check {graphDate(refresh.last_completed_at)}{refresh.scanned ? ` · ${refresh.scanned.toLocaleString()} records checked, ${refresh.queued.toLocaleString()} updated` : ""}.</> : " The first check has not finished yet."}
          {["scanning", "queued", "waiting"].includes(refresh.status) ? <> <IconHourglass size={13} aria-hidden="true" /> Checking now…</> : null}
        </p>
      ) : null}
      {groups.length ? (
        <div className="knowledge-overview-start">
          <h4>Start here</h4>
          <p>These are the most connected records. Pick one to see what it is linked to.</p>
          <div className="knowledge-overview-groups">
            {groups.map(group => (
              <div key={group.kind} className="knowledge-overview-group" data-kind={group.kind}>
                <span>{graphKindLabel(group.kind)}</span>
                {group.hubs.map(hub => (
                  <button key={hub.id} type="button" className="knowledge-overview-hub" aria-pressed={activeId === hub.id} onClick={() => onStart(hub.id, hub.title)}>
                    <strong>{hub.title}</strong><small>{hub.ref_id} · {hub.connections} {hub.connections === 1 ? "link" : "links"}</small>
                  </button>
                ))}
              </div>
            ))}
          </div>
        </div>
      ) : null}
    </section>
  );
}
