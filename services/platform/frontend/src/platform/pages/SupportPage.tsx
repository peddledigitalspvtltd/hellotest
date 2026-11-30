import { PageHeader } from "../../shared/components/PageHeader";
import { Panel } from "../../shared/components/Panel";

export function SupportPage() {
  return (
    <div className="page-content">
      <PageHeader title="Support Center" description="Contact your workspace administrator for account, project, or integration help." />
      <Panel title="Report a problem" showHeading>
        <div className="stack-list">
          <div className="stack-item">
            <div>
              <strong>Access or workspace setup</strong>
              <span>Include the project name and what you were trying to access.</span>
            </div>
          </div>
          <div className="stack-item">
            <div>
              <strong>Failed workflow, run, or integration</strong>
              <span>Include the run or workflow ID, the time of the failure, and the error shown in HelloTest.</span>
            </div>
          </div>
        </div>
      </Panel>
    </div>
  );
}
