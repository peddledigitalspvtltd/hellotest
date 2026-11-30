import { useReducer } from 'react';

type BuildTracking = {
    transactionId: string;
    projectId: string;
    caseIds: string[];
};
type ReviewStatus = 'idle' | 'queued' | 'running' | 'completed' | 'failed' | 'paused' | 'cancelled';
type Review = { tracking: BuildTracking | null; status: ReviewStatus; refreshError: string };
type Action =
    | { type: 'reset' }
    | { type: 'queued'; tracking: BuildTracking }
    | { type: 'activity'; tracking: BuildTracking; status: ReviewStatus }
    | { type: 'planRefresh'; error: string }
    | { type: 'cancelled'; transactionId: string };

const initial: Review = { tracking: null, status: 'idle', refreshError: '' };

function reducer(state: Review, action: Action): Review {
    switch (action.type) {
        case 'reset':
            return initial;
        case 'queued':
            return { ...initial, tracking: action.tracking, status: 'queued' };
        case 'planRefresh':
            return state.refreshError === action.error ? state : { ...state, refreshError: action.error };
        case 'cancelled':
            return state.tracking?.transactionId === action.transactionId ? { ...state, status: 'cancelled' } : state;
        case 'activity': {
            const { tracking, status } = action;
            if (state.status === status && state.tracking?.transactionId === tracking.transactionId
                && state.tracking.projectId === tracking.projectId && state.tracking.caseIds.length === tracking.caseIds.length
                && state.tracking.caseIds.every((id, index) => id === tracking.caseIds[index])) return state;
            return { ...state, tracking, status };
        }
    }
}

export function useAutomationBuildReview() {
    const [state, dispatch] = useReducer(reducer, initial);
    return {
        agentBuildTracking: state.tracking,
        agentBuildStatus: state.status,
        agentPlanRefreshError: state.refreshError,
        resetBuildReview: () => dispatch({ type: 'reset' }),
        reviewBuildAccepted: (tracking: BuildTracking) => dispatch({ type: 'queued', tracking }),
        reviewBuildActivity: (tracking: BuildTracking, status: ReviewStatus) => dispatch({ type: 'activity', tracking, status }),
        setAgentPlanRefreshError: (error: string) => dispatch({ type: 'planRefresh', error }),
        reviewBuildCancelled: (transactionId: string) => dispatch({ type: 'cancelled', transactionId })
    };
}
