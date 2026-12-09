import { Fragment, ReactNode } from 'react';
import { Info } from 'lucide-react';

interface ModelSpecProps {
  spec: string | null | undefined;
}

// Inline subset: **bold** and `code`. Everything else stays literal text.
function renderInline(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((part, i) => {
    if (part.length > 4 && part.startsWith('**') && part.endsWith('**')) {
      return <strong key={i} className="font-semibold text-[var(--text-emphasis)]">{renderInline(part.slice(2, -2))}</strong>;
    }
    if (part.length > 2 && part.startsWith('`') && part.endsWith('`')) {
      return <code key={i} className="px-1 rounded bg-[var(--surface-inset)] font-mono">{part.slice(1, -1)}</code>;
    }
    return <Fragment key={i}>{part}</Fragment>;
  });
}

/**
 * The model's `spec` note (CommonMark from /models). Renders a minimal safe
 * subset as React elements: paragraphs, "- " lists, **bold** and `code`.
 */
export function ModelSpec({ spec }: ModelSpecProps) {
  if (!spec || !spec.trim()) return null;

  const blocks = spec.trim().split(/\n\s*\n/);

  return (
    <div className="flex gap-1.5 p-2 rounded border border-blue-500/30 bg-blue-500/5 text-[10px] leading-snug text-[var(--text-secondary)]">
      <Info className="w-3 h-3 mt-0.5 shrink-0 text-blue-400" />
      <div className="space-y-1.5 min-w-0 break-words">
        {blocks.map((block, i) => {
          const lines = block.split('\n');
          if (lines.every((l) => /^\s*[-*]\s+/.test(l))) {
            return (
              <ul key={i} className="list-disc pl-3.5 space-y-0.5">
                {lines.map((l, j) => <li key={j}>{renderInline(l.replace(/^\s*[-*]\s+/, ''))}</li>)}
              </ul>
            );
          }
          return <p key={i}>{renderInline(lines.join(' '))}</p>;
        })}
      </div>
    </div>
  );
}
