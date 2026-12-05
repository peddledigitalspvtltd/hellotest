import { useQuery } from '@tanstack/react-query';
import { IconRefresh } from '@tabler/icons-react';
import { agenticApi } from '../../../api.client';

export function WorkflowTestDataSetPicker({ projectId, appTypeId, value, placeholder, onChange }: {
  projectId: string; appTypeId: string; value: string; placeholder: string; onChange: (id: string) => void;
}) {
  const testDataSets = useQuery({
    queryKey: ['workflow-test-data-sets', projectId, appTypeId],
    queryFn: ({ signal }) => agenticApi.workflowTestDataSets.list({ project_id: projectId, app_type_id: appTypeId }, { signal }),
    enabled: Boolean(projectId && appTypeId),
    retry: false,
    staleTime: 30_000,
  });
  const options = testDataSets.data ?? [];
  return <>
    <label><span>Test Data Set</span><select aria-label="Test Data Set" value={value} onChange={event => onChange(event.target.value)}>
      <option value="">{placeholder}</option>
      {value && !options.some(item => item.id === value) && <option value={value}>Unavailable Test Data Set · choose another</option>}
      {options.map(item => <option key={item.id} value={item.id}>{item.name}{item.app_type_id ? ' · application' : ' · shared'}</option>)}
    </select></label>
    <div className="studio-parameter-actions"><button type="button" className="ghost-button compact" disabled={testDataSets.isFetching}
      onClick={() => void testDataSets.refetch()}><IconRefresh size={14} />Refresh Test Data Sets</button></div>
    {testDataSets.isError ? <p role="alert">Test Data Sets could not be loaded. Refresh to retry.</p>
      : projectId && appTypeId && !testDataSets.isFetching && !options.length ? <p role="status">No Test Data Sets are available for this project and application.</p> : null}
  </>;
}
