import { useQuery } from '@tanstack/react-query';
import { agenticApi } from '../../../api.client';

export function useWorkflowTestEnvironments(projectId: string, appTypeId: string) {
  return useQuery({
    queryKey: ['workflow-test-environments', projectId, appTypeId],
    queryFn: ({ signal }) => agenticApi.workflowTestEnvironments.list({ project_id: projectId, app_type_id: appTypeId }, { signal }),
    enabled: Boolean(projectId && appTypeId),
    staleTime: 30_000,
    retry: false,
  });
}
