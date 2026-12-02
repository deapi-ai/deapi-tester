import { EXECUTION_BADGE_COLORS, executionKindOf } from '@/lib/constants';
import { EndpointDefinition } from '@/lib/types';

interface ExecutionBadgeProps {
  endpoint: Pick<EndpointDefinition, 'isAsync' | 'method' | 'priceOnly'>;
  // `list`: the endpoint selector; `header`: the form header.
  size: 'list' | 'header';
}

/** `async` (a job to track) or `sync` (result in the response) next to an endpoint; nothing for reads. */
export function ExecutionBadge({ endpoint, size }: ExecutionBadgeProps) {
  const kind = executionKindOf(endpoint);
  if (!kind) return null;
  const sizing = size === 'list' ? 'text-[9px] px-1 py-0.5' : 'text-[10px] px-1.5 py-0.5';
  const title = kind === 'async' ? 'Returns a request_id; the job is tracked until it finishes' : 'The result is in the response';
  return (
    <span className={`${sizing} ${EXECUTION_BADGE_COLORS[kind]} rounded`} title={title}>
      {kind}
    </span>
  );
}
