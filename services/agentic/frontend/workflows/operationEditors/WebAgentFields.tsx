import type { WorkflowOperationEditorProps } from "./operationEditorTypes";
import {useHttpConnection} from './shared/connectionState';
import {ManagedConnectionFields} from './shared/ManagedConnectionFields';
import {HttpRequestFields} from './shared/HttpRequestFields';
export function WebAgentFields(props:WorkflowOperationEditorProps){
const {connections,connection,onConnectionChange}=useHttpConnection(props,true);
return <>
  <p className="studio-caption">Fetches an HTTP response using GET. New workflows can use HTTP Request for this operation. Use Web Automation Agent to convert and execute a manual browser Test Case, or Browser Quality Agent to review a rendered page.</p>
  <ManagedConnectionFields data={props.data} protocol="http" connections={connections} onConnectionChange={onConnectionChange}/>
  <HttpRequestFields {...props} connection={connection} readOnly={true}/>
</>;
}
