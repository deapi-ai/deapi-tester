'use client';

import { useState } from 'react';
import { ChevronRight, ExternalLink, Download, Trash2, Loader2, Copy, ClipboardCopy, ClipboardCheck } from 'lucide-react';
import { Job, JsonValue } from '@/lib/types';
import { STATUS_BG_COLORS } from '@/lib/constants';
import {
  formatTime,
  formatCost,
  formatProgress,
  getResultType,
  getResultText,
  isVideoDescriptionJob,
} from '@/lib/format-utils';
import { useSettings } from '@/components/SettingsContext';
import { JobTranscription } from '@/components/jobs/JobTranscription';
import { JobVideoDescription } from '@/components/jobs/JobVideoDescription';
import { JobPromptBoost } from '@/components/jobs/JobPromptBoost';
import { JobWebResults } from '@/components/jobs/JobWebResults';
import { JobSdkInfo } from '@/components/jobs/JobSdkInfo';
import { resultMediaUrl } from '@/lib/result-url';

interface PollUpdate {
  timestamp: number;
  attempt: number;
  maxAttempts: number;
  status: string;
  data: JsonValue;
  source: 'ws' | 'poll';
}

interface ActiveJob {
  job: Job;
  isPolling: boolean;
  pollUpdates: PollUpdate[];
  finalResult: JsonValue | null;
  error: string | null;
}

interface DownloadState {
  isDownloading: boolean;
  downloaded: boolean;
  localPath?: string;
  error?: string;
}

interface JobRowProps {
  job: Job;
  activeJob?: ActiveJob;
  isPollingExpanded: boolean;
  isRawExpanded: boolean;
  downloadState?: DownloadState;
  now: number;
  onTogglePolling: (jobId: string) => void;
  onToggleRaw: (jobId: string) => void;
  onOpenResult: (url: string) => void;
  onDownload: (job: Job, resultUrl: string) => void;
  onDelete: (jobId: string) => void;
  onDuplicate: (job: Job) => void;
}

export function JobRow({
  job,
  activeJob,
  isPollingExpanded,
  isRawExpanded,
  downloadState,
  now,
  onTogglePolling,
  onToggleRaw,
  onOpenResult,
  onDownload,
  onDelete,
  onDuplicate,
}: JobRowProps) {
  const { showResponseHeaders } = useSettings();
  const [copiedOutput, setCopiedOutput] = useState(false);
  const [copiedRequestId, setCopiedRequestId] = useState(false);
  const [showPromptBoost, setShowPromptBoost] = useState(false);
  const lastUpdate = activeJob?.pollUpdates[activeJob.pollUpdates.length - 1];
  const hasResponseHeaders =
    !!job.rawResponseHeaders && Object.keys(job.rawResponseHeaders).length > 0;
  // Text output (OCR, transcription, prompt booster) — offer a one-click copy.
  const resultText = getResultText(job);

  const handleCopyRequestId = () => {
    if (!job.requestId) return;
    navigator.clipboard.writeText(job.requestId);
    setCopiedRequestId(true);
    setTimeout(() => setCopiedRequestId(false), 1500);
  };

  const handleCopyOutput = () => {
    if (!resultText) return;
    navigator.clipboard.writeText(resultText);
    setCopiedOutput(true);
    setTimeout(() => setCopiedOutput(false), 1500);
  };

  const getResultUrl = (): string | null => {
    if (job.resultUrl) return job.resultUrl;
    if (activeJob?.finalResult) {
      const result = activeJob.finalResult as Record<string, JsonValue>;
      if (result.result_url) return result.result_url as string;
    }
    if (job.rawResponse) {
      const response = job.rawResponse as Record<string, JsonValue>;
      const data = response.data as Record<string, JsonValue> | undefined;
      if (data?.result_url) return data.result_url as string;
    }
    return null;
  };

  // Pre-request estimate: what the endpoint's /price call quoted at submit time
  // (including the inline prompt-boost fee when the request asked for one).
  const getEstimate = (): number | null =>
    job.costCredits !== undefined && job.costCredits !== null ? job.costCredits : null;

  // What the request actually cost. deAPI reports `price` on the job status once
  // the request is terminal; prefer the persisted value and fall back to the
  // live status payload, since the job row is not refetched after every poll.
  const readPrice = (
    source: Record<string, JsonValue> | undefined | null
  ): { amount: number; isEstimated: boolean } | null => {
    const price = source?.price as { amount?: number; is_estimated?: boolean } | null | undefined;
    if (price && typeof price.amount === 'number') {
      return { amount: price.amount, isEstimated: price.is_estimated === true };
    }
    // v1 shape, still emitted by some sync endpoints.
    if (typeof source?.cost_credits === 'number') {
      return { amount: source.cost_credits, isEstimated: false };
    }
    return null;
  };

  const getFinalPrice = (): { amount: number; isEstimated: boolean } | null => {
    if (job.finalPrice && typeof job.finalPrice.amount === 'number') return job.finalPrice;
    const fromLive = readPrice(activeJob?.finalResult as Record<string, JsonValue> | null);
    if (fromLive) return fromLive;
    const response = job.rawResponse as Record<string, JsonValue> | undefined;
    return readPrice(response?.data as Record<string, JsonValue> | undefined);
  };

  const resultUrl = getResultUrl();
  // A "Check Price" row: the request went to the endpoint's /price path, so its
  // figure is a quote — nothing was charged for it.
  const isQuote = job.isPriceCheck === true;
  const estimate = getEstimate();
  const finalPrice = getFinalPrice();
  // Same figure quoted and charged → show it once. Floats come back from two
  // different calculations, so compare with a tolerance rather than ===.
  const priceMatchesEstimate =
    finalPrice !== null && estimate !== null && Math.abs(finalPrice.amount - estimate) < 1e-9;
  const promptBoost = job.promptBoost;
  // The prompt boost is charged on its own — the job's `price` covers the
  // inference only — so it is reported next to the price, never inside it.
  // Zero means the environment does not charge for boosts (some environments
  // quote it at 0) — nothing worth a badge.
  const boostFee = job.estimateBreakdown?.boost || undefined;
  // Derived from the result URL extension (most reliable) with the endpoint's
  // group as fallback — robust to the v2 path stored in job.endpointId.
  const resultType = getResultType(job.endpointId, resultUrl);

  return (
    <div className="hover:bg-[var(--hover)]">
      {/* Job Row - 3 columns */}
      <div className="grid grid-cols-12 gap-4 px-4 py-3 items-center">
        {/* Column 1: Job Info (5 cols) */}
        <div className="col-span-5 flex items-center gap-3 min-w-0">
          <span
            className={`w-2.5 h-2.5 rounded-full flex-shrink-0 ${STATUS_BG_COLORS[job.status] || 'bg-[var(--muted)]'} ${
              activeJob?.isPolling || job.status === 'sending' || job.status === 'pending' ? 'status-pulse' : ''
            }`}
          />
          <div className="min-w-0 flex-1">
            <div className="flex items-baseline gap-2 flex-nowrap">
              <span className="text-sm font-medium text-[var(--text-primary)] flex-shrink-0">
                {job.endpointId}
              </span>
              {/* Price: the estimate until the job finishes, then what it actually
                  cost. Both are shown only when they differ. */}
              {finalPrice === null && estimate !== null && (
                <span
                  className="text-[10px] font-mono text-yellow-500 flex-shrink-0"
                  title="Estimated price (quoted before the request)"
                >
                  ~${formatCost(estimate)}
                </span>
              )}
              {finalPrice !== null && (
                <span className="flex items-baseline gap-1 flex-shrink-0">
                  {!priceMatchesEstimate && estimate !== null && (
                    <span
                      className="text-[10px] font-mono text-[var(--muted)] line-through"
                      title="Estimated price (quoted before the request)"
                    >
                      ${formatCost(estimate)}
                    </span>
                  )}
                  <span
                    className={`text-[10px] font-mono ${
                      isQuote
                        ? 'text-blue-400'
                        : finalPrice.isEstimated
                          ? 'text-yellow-500'
                          : 'text-green-400'
                    }`}
                    title={
                      isQuote
                        ? 'Quoted price — this was a price check, nothing was charged'
                        : finalPrice.isEstimated
                          ? 'Charge still settling (partner model) — this figure can change'
                          : priceMatchesEstimate
                            ? 'Final price — matches the estimate'
                            : 'Final price charged for this request'
                    }
                  >
                    {finalPrice.isEstimated ? '~' : ''}${formatCost(finalPrice.amount)}
                  </span>
                </span>
              )}
              {boostFee !== undefined && (
                <span
                  className="text-[10px] font-mono text-purple-300 flex-shrink-0"
                  title={
                    isQuote
                      ? 'Prompt boost fee (quoted separately — the /price endpoints do not include it)'
                      : 'Prompt boost fee (estimated, billed separately from the inference)'
                  }
                >
                  +${formatCost(boostFee)}
                </span>
              )}
              {job.promptBoosted && (
                <button
                  type="button"
                  onClick={() => setShowPromptBoost((v) => !v)}
                  title="Prompt boosted by deAPI (enhance_prompt) — click to see the original and boosted prompt"
                  className={`text-[10px] px-1 rounded flex-shrink-0 transition-colors ${
                    showPromptBoost
                      ? 'bg-purple-500/35 text-purple-200'
                      : 'bg-purple-500/20 text-purple-300 hover:bg-purple-500/30'
                  }`}
                >
                  ✨ boosted
                </button>
              )}
            </div>
            <div className="flex items-baseline gap-2 min-w-0">
              {job.requestId && (
                <button
                  type="button"
                  onClick={handleCopyRequestId}
                  title="Copy request id"
                  className={`text-[10px] font-mono flex-shrink-0 transition-colors ${
                    copiedRequestId ? 'text-green-400' : 'text-[var(--muted)] hover:text-blue-400'
                  }`}
                >
                  {copiedRequestId ? 'copied' : job.requestId}
                </button>
              )}
              <div className="text-xs text-[var(--text-faint)] truncate font-mono min-w-0">
                {typeof job.params.prompt === 'string'
                  ? job.params.prompt
                  : typeof job.params.text === 'string'
                    ? job.params.text
                    : typeof job.params.input === 'string'
                      ? job.params.input
                      : '—'}
              </div>
            </div>
          </div>
        </div>

        {/* Column 2: Polling & Status (4 cols) */}
        <div className="col-span-4 flex items-center gap-2 pl-6">
          {activeJob && activeJob.pollUpdates.length > 0 && (() => {
            const firstPollUpdate = activeJob.pollUpdates[0];
            const lastPollUpdate = activeJob.pollUpdates[activeJob.pollUpdates.length - 1];
            const apiData = (lastPollUpdate?.data as Record<string, unknown>)?.data as Record<string, unknown> | undefined;
            const pollProgress = formatProgress(apiData?.progress);
            const elapsedSec = Math.floor(
              ((activeJob.isPolling ? now : lastPollUpdate?.timestamp) - firstPollUpdate?.timestamp) / 1000
            );

            return (
              <div className="flex items-center gap-2 text-[10px] font-mono">
                {pollProgress !== null && <span className="text-blue-400">{pollProgress}%</span>}
                <span className="text-[var(--muted)]">{elapsedSec}s</span>
              </div>
            );
          })()}

          {job.rawRequest && (
            <button
              onClick={() => onToggleRaw(job.id)}
              className={`px-2 py-1 text-[10px] rounded transition-colors ${
                isRawExpanded
                  ? 'bg-[var(--border-strong)] text-[var(--text-primary)]'
                  : 'text-[var(--muted)] hover:text-[var(--text-primary)] bg-[var(--hover)] hover:bg-[var(--surface-2)]'
              }`}
            >
              Raw
            </button>
          )}

          {activeJob && activeJob.pollUpdates.length > 0 && (
            <button
              onClick={() => onTogglePolling(job.id)}
              className={`flex items-center gap-1 px-2 py-1 text-[10px] rounded transition-colors ${
                isPollingExpanded
                  ? 'bg-[var(--border-strong)] text-[var(--text-primary)]'
                  : 'text-[var(--muted)] hover:text-[var(--text-primary)] bg-[var(--hover)] hover:bg-[var(--surface-2)]'
              }`}
            >
              <ChevronRight className={`w-2 h-2 transition-transform ${isPollingExpanded ? 'rotate-90' : ''}`} />
              {activeJob.pollUpdates.length}
            </button>
          )}

          {(() => {
            let displayStatus: string;
            let statusClass: string;

            if (activeJob?.error) {
              displayStatus = 'CONNECTION LOST';
              statusClass = 'failed';
            } else if (lastUpdate?.status) {
              displayStatus = lastUpdate.status.toUpperCase();
              statusClass =
                lastUpdate.status === 'done'
                  ? 'completed'
                  : lastUpdate.status === 'error'
                    ? 'failed'
                    : lastUpdate.status;
            } else if (job.status === 'failed' && !activeJob?.pollUpdates?.length) {
              displayStatus = 'REQUEST FAILURE';
              statusClass = 'failed';
            } else {
              displayStatus = job.status.toUpperCase();
              statusClass = job.status;
            }

            return <span className={`status-badge status-${statusClass}`}>{displayStatus}</span>;
          })()}

          {job.status === 'failed' && job.error && (
            <span className="text-[10px] text-red-400 truncate max-w-[150px]" title={job.error}>
              {job.error}
            </span>
          )}

          <span className="text-[10px] text-[var(--text-faint)]">{formatTime(job.createdAt)}</span>
        </div>

        {/* Column 3: Preview & Actions (3 cols) */}
        <div className="col-span-3 flex items-center justify-end gap-2">
          {resultUrl && (resultType === 'image' || resultType === 'video') && (
            <div
              className="w-12 h-12 rounded bg-[var(--surface)] overflow-hidden cursor-pointer hover:ring-2 hover:ring-blue-500 transition-all flex-shrink-0"
              onClick={() => onOpenResult(resultUrl)}
            >
              {resultType === 'image' ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={resultMediaUrl(resultUrl)} alt="" className="w-full h-full object-cover" />
              ) : (
                <video src={resultMediaUrl(resultUrl)} className="w-full h-full object-cover" muted />
              )}
            </div>
          )}

          {resultUrl && resultType === 'audio' && (
            <audio src={resultMediaUrl(resultUrl)} controls className="h-8 w-32 flex-shrink-0" style={{ minWidth: '128px' }} />
          )}

          {activeJob?.isPolling && !resultUrl && (resultType === 'image' || resultType === 'video' || resultType === 'audio') &&
            (() => {
              const lastPoll = activeJob.pollUpdates[activeJob.pollUpdates.length - 1];
              const pollApiData = (lastPoll?.data as Record<string, unknown>)?.data as Record<string, unknown> | undefined;
              const previewBase64 = pollApiData?.preview as string | undefined;

              if (previewBase64 && resultType === 'image') {
                return (
                  <div className="w-12 h-12 rounded bg-[var(--surface)] overflow-hidden flex-shrink-0 relative">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={`data:image/jpeg;base64,${previewBase64}`}
                      alt="Preview"
                      className="w-full h-full object-cover opacity-70"
                    />
                    <div className="absolute inset-0 flex items-center justify-center">
                      <Loader2 className="w-3 h-3 text-white/70 animate-spin" />
                    </div>
                  </div>
                );
              }

              return (
                <div className="w-12 h-12 rounded bg-[var(--surface)] flex items-center justify-center flex-shrink-0">
                  <Loader2 className="w-4 h-4 text-[var(--border-strong)] animate-spin" />
                </div>
              );
            })()}

          {resultUrl && job.status === 'completed' && (
            <>
              <button
                onClick={() => onOpenResult(resultUrl)}
                className="p-1.5 text-[var(--muted)] hover:text-blue-400 transition-colors"
                title="Open"
              >
                <ExternalLink className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={() => onDownload(job, resultUrl)}
                disabled={downloadState?.isDownloading}
                className={`p-1.5 transition-colors ${
                  downloadState?.downloaded ? 'text-green-400' : 'text-[var(--muted)] hover:text-green-400'
                }`}
                title="Download"
              >
                <Download className="w-3.5 h-3.5" />
              </button>
            </>
          )}

          {resultText && (
            <button
              onClick={handleCopyOutput}
              className={`p-1.5 transition-colors ${
                copiedOutput ? 'text-green-400' : 'text-[var(--muted)] hover:text-blue-400'
              }`}
              title="Copy text output to clipboard"
            >
              {copiedOutput ? (
                <ClipboardCheck className="w-3.5 h-3.5" />
              ) : (
                <ClipboardCopy className="w-3.5 h-3.5" />
              )}
            </button>
          )}

          <button
            onClick={() => onDuplicate(job)}
            className="p-1.5 text-[var(--muted)] hover:text-blue-400 transition-colors"
            title="Duplicate request — load these parameters into the form"
          >
            <Copy className="w-3.5 h-3.5" />
          </button>

          <button
            onClick={() => onDelete(job.id)}
            className="p-1.5 text-[var(--muted)] hover:text-red-400 transition-colors"
            title="Delete"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Text results. A video description is a JSON event index with its own
          panel; the transcription panel renders only for jobs deAPI reported a
          `transcription` or `metadata` block for (self-hiding otherwise) — and
          a description with include_metadata has one, so it must not get both. */}
      {isVideoDescriptionJob(job) ? (
        <JobVideoDescription job={job} resultUrl={resultUrl} />
      ) : (
        <JobTranscription job={job} resultUrl={resultUrl} />
      )}

      {/* Web search / contents: each page with its status and the charged cost
          (self-hiding for every other job). */}
      <JobWebResults job={job} />

      {/* Inline prompt-boost result — opened from the row's "boosted" chip, so
          it costs no vertical space until asked for. */}
      {showPromptBoost && <JobPromptBoost job={job} />}

      {/* Expanded Raw Request & Response */}
      {isRawExpanded && (job.rawRequest || job.rawResponse || (showResponseHeaders && hasResponseHeaders)) && (
        <div className="px-4 pb-3 space-y-2">
          {job.sdk && <JobSdkInfo sdk={job.sdk} />}
          {job.rawRequest && (
            <div className="bg-[var(--surface-inset)] border border-[var(--border-dim)] rounded p-2">
              <div className="flex items-center justify-between mb-1">
                <span className="text-[10px] text-[var(--muted)] uppercase tracking-wide">Raw Request</span>
                <button
                  onClick={() => navigator.clipboard.writeText(JSON.stringify(job.rawRequest, null, 2))}
                  className="text-[10px] text-[var(--muted)] hover:text-[var(--text-primary)]"
                >
                  Copy
                </button>
              </div>
              <pre className="text-[10px] font-mono text-[var(--text-secondary)] overflow-x-auto max-h-40">
                {JSON.stringify(job.rawRequest, null, 2)}
              </pre>
            </div>
          )}
          {showResponseHeaders && hasResponseHeaders && (
            <div className="bg-[var(--surface-inset)] border border-[var(--border-dim)] rounded p-2">
              <div className="flex items-center justify-between mb-1">
                <span className="text-[10px] text-[var(--muted)] uppercase tracking-wide">Response Headers</span>
                <button
                  onClick={() => navigator.clipboard.writeText(JSON.stringify(job.rawResponseHeaders, null, 2))}
                  className="text-[10px] text-[var(--muted)] hover:text-[var(--text-primary)]"
                >
                  Copy
                </button>
              </div>
              <pre className="text-[10px] font-mono text-[var(--text-secondary)] overflow-x-auto max-h-40">
                {Object.entries(job.rawResponseHeaders!)
                  .map(([k, v]) => `${k}: ${v}`)
                  .join('\n')}
              </pre>
            </div>
          )}
          {job.rawResponse && (
            <div className="bg-[var(--surface-inset)] border border-[var(--border-dim)] rounded p-2">
              <div className="flex items-center justify-between mb-1">
                <span className="text-[10px] text-[var(--muted)] uppercase tracking-wide">Raw Response</span>
                <button
                  onClick={() => navigator.clipboard.writeText(JSON.stringify(job.rawResponse, null, 2))}
                  className="text-[10px] text-[var(--muted)] hover:text-[var(--text-primary)]"
                >
                  Copy
                </button>
              </div>
              <pre className="text-[10px] font-mono text-[var(--text-secondary)] overflow-x-auto max-h-40">
                {JSON.stringify(job.rawResponse, null, 2)}
              </pre>
            </div>
          )}
        </div>
      )}

      {/* Expanded Polling Details */}
      {isPollingExpanded && activeJob && activeJob.pollUpdates.length > 0 && (() => {
        const firstUpdate = activeJob.pollUpdates[0];
        const lastUpdateData = activeJob.pollUpdates[activeJob.pollUpdates.length - 1];
        const elapsedMs =
          ((activeJob.isPolling ? now : lastUpdateData?.timestamp) || Date.now()) - (firstUpdate?.timestamp || Date.now());
        const elapsedSec = Math.floor(elapsedMs / 1000);
        const apiData = (lastUpdateData?.data as Record<string, unknown>)?.data as Record<string, unknown> | undefined;
        const progressData = formatProgress(apiData?.progress);

        return (
          <div className="bg-[var(--surface-inset)] border-t border-[var(--border-dim)]">
            <div className="px-4 py-2">
              <div className="flex items-center justify-between mb-2 text-[10px]">
                <span className="text-[var(--muted)] uppercase tracking-wide">Polling Updates</span>
                <div className="flex items-center gap-3 text-[var(--text-secondary)] font-mono">
                  {progressData !== null && <span className="text-blue-400">{progressData}%</span>}
                  <span>
                    {elapsedSec}s{activeJob.isPolling && <span className="ml-1 text-blue-400">(running)</span>}
                  </span>
                </div>
              </div>
              <div className="space-y-1">
                {activeJob.pollUpdates
                  .slice()
                  .reverse()
                  .map((update, idx) => {
                    const updateApiData = (update.data as Record<string, unknown>)?.data as
                      | Record<string, unknown>
                      | undefined;
                    const updateProgress = formatProgress(updateApiData?.progress);
                    return (
                      <details key={activeJob.pollUpdates.length - idx} className="group">
                        <summary className="flex items-center gap-3 px-2 py-1.5 rounded hover:bg-[var(--hover)] cursor-pointer text-xs">
                          <ChevronRight className="w-2 h-2 text-[var(--text-faint)] transition-transform group-open:rotate-90 flex-shrink-0" />
                          <span className="text-[var(--text-faint)] font-mono w-8">#{update.attempt}</span>
                          <span
                            className={`text-[9px] px-1 py-0.5 rounded font-medium ${
                              update.source === 'ws'
                                ? 'bg-blue-500/15 text-blue-400'
                                : 'bg-[var(--surface-2)] text-[var(--muted)]'
                            }`}
                            title={update.source === 'ws' ? 'Received over WebSocket' : 'Received via polling'}
                          >
                            {update.source === 'ws' ? 'WS' : 'POLL'}
                          </span>
                          <span
                            className={`font-medium ${
                              update.status === 'done'
                                ? 'text-green-500'
                                : update.status === 'error'
                                  ? 'text-red-500'
                                  : update.status === 'processing'
                                    ? 'text-blue-400'
                                    : 'text-yellow-500'
                            }`}
                          >
                            {update.status}
                          </span>
                          {updateProgress !== null && (
                            <span className="text-blue-400 font-mono">{updateProgress}%</span>
                          )}
                          <span className="text-[var(--text-faint)] flex-1 text-right">
                            +{Math.floor((update.timestamp - firstUpdate.timestamp) / 1000)}s
                          </span>
                        </summary>
                        <div className="ml-5 mt-1 mb-2">
                          <pre className="text-[10px] font-mono text-[var(--muted)] bg-[var(--surface)] rounded p-2 overflow-x-auto max-h-32">
                            {JSON.stringify(update.data, null, 2)}
                          </pre>
                        </div>
                      </details>
                    );
                  })}
              </div>
            </div>
          </div>
        );
      })()}

      {activeJob?.error && (
        <div className="px-4 pb-3">
          <div className="p-2 bg-red-900/20 border border-red-800/50 rounded text-xs text-red-400">
            {activeJob.error}
          </div>
        </div>
      )}
    </div>
  );
}
