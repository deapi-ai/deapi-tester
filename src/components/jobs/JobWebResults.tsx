'use client';

import { Globe } from 'lucide-react';
import { formatCost } from '@/lib/format-utils';
import { Job } from '@/lib/types';
import { readWebResults } from '@/lib/web';

interface JobWebResultsProps {
  job: Job;
}

// Status chip colours: ok is green, a page the site could not serve is
// amber, anything else (blocked, unsupported, unknown) red.
function statusClass(status: string): string {
  if (status === 'ok') return 'bg-green-500/15 text-green-400';
  if (status === 'not_found' || status === 'timeout' || status === 'target_error') {
    return 'bg-yellow-500/15 text-yellow-400';
  }
  return 'bg-red-500/15 text-red-400';
}

/**
 * Web search / web contents result for a job: the charged cost and each page
 * with its status (and `reason`, when the API gives one), title and what came
 * back for it. Pages that are not `ok` are not charged. Self-hiding: renders
 * only for a response that carries `results` (not for errors or price checks).
 */
export function JobWebResults({ job }: JobWebResultsProps) {
  if (job.isPriceCheck || !job.endpointId.startsWith('web/')) return null;
  const view = readWebResults(job.rawResponse);
  if (!view) return null;

  const counts = Object.entries(view.statusCounts)
    .map(([status, n]) => `${n} ${status}`)
    .join(', ');

  return (
    <div className="px-4 pb-3">
      <div className="bg-[var(--surface-inset)] border border-[var(--border-dim)] rounded">
        <div className="flex items-center gap-2 px-2 py-1.5">
          <Globe className="w-3 h-3 text-[var(--muted)]" />
          <span className="text-[10px] text-[var(--muted)] uppercase tracking-wide">
            {view.pages.length} page{view.pages.length === 1 ? '' : 's'}
          </span>
          {counts && <span className="text-[10px] text-[var(--text-secondary)]">{counts}</span>}
          <div className="flex-1" />
          {view.cost !== undefined && (
            <span className="text-[10px] font-mono text-[var(--text-secondary)]" title="Charged cost (USD)">
              cost {formatCost(view.cost)}
            </span>
          )}
        </div>

        <div className="border-t border-[var(--border-dim)] px-2 py-2 space-y-1.5">
          {view.pages.map((page, i) => (
            <div key={`${i}-${page.url}`} className="text-[11px] space-y-0.5">
              <div className="flex items-center gap-1.5 min-w-0">
                <span className={`text-[9px] px-1 rounded flex-shrink-0 ${statusClass(page.status)}`}>
                  {page.status}
                </span>
                {page.reason && (
                  <span className="text-[9px] font-mono text-[var(--text-faint)] flex-shrink-0">{page.reason}</span>
                )}
                <span className="truncate text-[var(--text-secondary)]" title={page.url}>
                  {page.title ?? page.url}
                </span>
              </div>
              <div className="pl-1 text-[9px] font-mono text-[var(--text-faint)] truncate">
                {page.url}
                {page.publishedAt ? ` · ${page.publishedAt}` : ''}
                {page.textLength !== undefined ? ` · text ${page.textLength} chars` : ''}
                {page.excerpts !== undefined ? ` · ${page.excerpts} excerpts` : ''}
              </div>
              {page.summary && (
                <p className="pl-1 text-[10px] text-[var(--text-secondary)] whitespace-pre-wrap">{page.summary}</p>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
