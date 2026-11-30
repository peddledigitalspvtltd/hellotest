import { useEffect, useState } from 'react';

export function useWorkflowSearch(search: string) {
  const text = search.trim();
  const [query, setQuery] = useState(text);
  useEffect(() => {
    const timer = window.setTimeout(() => setQuery(text), text ? 250 : 0);
    return () => window.clearTimeout(timer);
  }, [text]);
  return { query, searchPending: text !== query };
}
