import type { WorkflowOperationEditorProps } from "./operationEditorTypes";
import {useHttpConnection} from './shared/connectionState';
import {ManagedConnectionFields} from './shared/ManagedConnectionFields';
import {HttpRequestFields} from './shared/HttpRequestFields';
function HttpApiToolFields(props:WorkflowOperationEditorProps){
const {connections,connection,onConnectionChange}=useHttpConnection(props,false);
return <><ManagedConnectionFields data={props.data} protocol="http" connections={connections} onConnectionChange={onConnectionChange}/><HttpRequestFields {...props} connection={connection} readOnly={false}/></>;
}

export function ApiToolFields(props:WorkflowOperationEditorProps){
  const resource = typeof props.data.apiResource === "string" ? props.data.apiResource : "";
  return <>
    <label><span>Source</span><select aria-label="API source" value={resource} onChange={event => {
      const apiResource = event.target.value;
      props.onChange(apiResource === "workspaceSprintStories"
        ? { apiResource, apiMethod: "GET", apiUrl: "", apiBody: "", apiAuth: "", connectionId: "", credentialId: "", retryCount: "0" }
        : apiResource === "sprintStories" ? { apiResource, apiMethod: "GET", apiBody: "" } : { apiResource });
    }}>
      <option value="">HTTP endpoint</option>
      <option value="workspaceSprintStories">Workspace Sprint Stories</option>
      <option value="sprintStories">Sprint Stories via managed HTTP</option>
    </select></label>
    {resource === "workspaceSprintStories" ? <p className="studio-caption">
      Reads all Stories for the selected Sprint in this project using the workflow actor's current access.
    </p> : <HttpApiToolFields {...props}/>}
  </>;
}
