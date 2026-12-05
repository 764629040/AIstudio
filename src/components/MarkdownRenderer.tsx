import React from 'react';

interface MarkdownRendererProps {
  content: string;
  className?: string;
  readOnly?: boolean;
}

function renderInline(text: string): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  // Matches **bold**, `code`, or *italic*
  const tokenRe = /(\*\*([^*]+)\*\*|`([^`]+)`|\*([^*]+)\*)/g;
  let lastIdx = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > lastIdx) {
      nodes.push(text.slice(lastIdx, match.index));
    }
    if (match[2] !== undefined) {
      nodes.push(
        <strong key={key++} className="font-semibold text-zinc-100">
          {match[2]}
        </strong>,
      );
    } else if (match[3] !== undefined) {
      nodes.push(
        <code
          key={key++}
          className="px-1.5 py-0.5 rounded bg-zinc-800/90 text-amber-300 font-mono text-[0.9em]"
        >
          {match[3]}
        </code>,
      );
    } else if (match[4] !== undefined) {
      nodes.push(
        <em key={key++} className="italic text-zinc-200">
          {match[4]}
        </em>,
      );
    }
    lastIdx = match.index + match[0].length;
  }

  if (lastIdx < text.length) {
    nodes.push(text.slice(lastIdx));
  }
  return nodes;
}

function splitTableRow(line: string): string[] {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((c) => c.trim());
}

function isTableSeparator(line: string): boolean {
  const t = line.trim();
  if (!t.includes('|')) return false;
  const cells = splitTableRow(t);
  return cells.length >= 2 && cells.every((c) => /^:?-{2,}:?$/.test(c));
}

export default function MarkdownRenderer({
  content,
  className = '',
  readOnly = true,
}: MarkdownRendererProps) {
  const trimmed = (content || '').trim();
  if (!trimmed) {
    return (
      <div className={`text-xs text-zinc-500 ${readOnly ? 'select-none' : ''} ${className}`}>
        暂无内容
      </div>
    );
  }

  const lines = trimmed.split(/\r?\n/);
  const blocks: React.ReactNode[] = [];
  let i = 0;
  let bKey = 0;

  while (i < lines.length) {
    const line = lines[i];
    const t = line.trim();

    if (!t) {
      i += 1;
      continue;
    }

    // Fenced code block
    if (t.startsWith('```')) {
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push(
        <pre
          key={bKey++}
          className="p-3.5 rounded-md bg-[#09090B] border border-zinc-800/90 font-mono text-xs text-zinc-300 overflow-x-auto leading-relaxed"
        >
          {codeLines.join('\n')}
        </pre>,
      );
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(t)) {
      blocks.push(<hr key={bKey++} className="border-zinc-800/90 my-3" />);
      i += 1;
      continue;
    }

    // Headings
    const headingMatch = t.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      const level = headingMatch[1].length;
      const text = headingMatch[2].trim();
      if (level === 1) {
        blocks.push(
          <h2 key={bKey++} className="text-base font-semibold text-zinc-100 pt-1 pb-1.5 border-b border-zinc-800/80">
            {renderInline(text)}
          </h2>,
        );
      } else if (level === 2) {
        blocks.push(
          <h3 key={bKey++} className="text-sm font-semibold text-zinc-100 pt-2">
            {renderInline(text)}
          </h3>,
        );
      } else {
        blocks.push(
          <h4 key={bKey++} className="text-xs font-semibold text-amber-300 pt-1.5">
            {renderInline(text)}
          </h4>,
        );
      }
      i += 1;
      continue;
    }

    // Markdown table
    if (t.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1])) {
      const headers = splitTableRow(t);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length) {
        const rl = lines[i].trim();
        if (!rl || !rl.includes('|') || isTableSeparator(rl)) break;
        const cells = splitTableRow(rl);
        rows.push(headers.map((_, idx) => cells[idx] ?? ''));
        i += 1;
      }
      blocks.push(
        <div key={bKey++} className="w-full max-w-full overflow-x-auto rounded-md border border-zinc-800 bg-[#0d0d10]">
          <table className="w-full text-xs text-left border-collapse">
            <thead>
              <tr className="border-b border-zinc-800 bg-zinc-900/75 text-zinc-400">
                {headers.map((h, hi) => (
                  <th key={hi} className="px-3 py-2 font-medium whitespace-nowrap">
                    {renderInline(h)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800/70">
              {rows.length === 0 ? (
                <tr>
                  <td colSpan={headers.length} className="px-3 py-4 text-center text-zinc-500">
                    暂无记录
                  </td>
                </tr>
              ) : (
                rows.map((r, ri) => (
                  <tr key={ri} className="hover:bg-zinc-900/35">
                    {r.map((cell, ci) => (
                      <td key={ci} className="px-3 py-2 text-zinc-200 leading-relaxed align-top">
                        {cell ? renderInline(cell) : <span className="text-zinc-600">—</span>}
                      </td>
                    ))}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }

    // Blockquote lines (no thick border-l-4; subtle surface container per design constitution)
    if (t.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i += 1;
      }
      blocks.push(
        <div
          key={bKey++}
          className="px-3.5 py-2.5 rounded-md bg-zinc-900/60 border border-zinc-800/80 text-xs text-zinc-300 space-y-1 leading-relaxed"
        >
          {quoteLines.map((ql, qi) => (
            <div key={qi}>{renderInline(ql)}</div>
          ))}
        </div>,
      );
      continue;
    }

    // Unordered list
    if (/^[-*•]\s+/.test(t)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*•]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*•]\s+/, ''));
        i += 1;
      }
      blocks.push(
        <ul key={bKey++} className="space-y-1.5 pl-4 list-disc text-xs text-zinc-200 leading-relaxed marker:text-zinc-600">
          {items.map((it, ii) => (
            <li key={ii}>{renderInline(it)}</li>
          ))}
        </ul>,
      );
      continue;
    }

    // Ordered list
    if (/^\d+\.\s+/.test(t)) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^\d+\.\s+/, ''));
        i += 1;
      }
      blocks.push(
        <ol key={bKey++} className="space-y-1.5 pl-4 list-decimal text-xs text-zinc-200 leading-relaxed marker:text-zinc-500">
          {items.map((it, ii) => (
            <li key={ii}>{renderInline(it)}</li>
          ))}
        </ol>,
      );
      continue;
    }

    // Paragraph (group consecutive plain text lines)
    const paraLines: string[] = [];
    while (i < lines.length) {
      const cur = lines[i].trim();
      if (
        !cur ||
        cur.startsWith('#') ||
        cur.startsWith('>') ||
        cur.startsWith('```') ||
        /^[-*•]\s+/.test(cur) ||
        /^\d+\.\s+/.test(cur) ||
        /^(-{3,}|\*{3,}|_{3,})$/.test(cur) ||
        (cur.includes('|') && i + 1 < lines.length && isTableSeparator(lines[i + 1]))
      ) {
        break;
      }
      paraLines.push(cur);
      i += 1;
    }
    blocks.push(
      <p key={bKey++} className="text-[13px] text-zinc-200 leading-7 whitespace-pre-wrap break-words">
        {renderInline(paraLines.join('\n'))}
      </p>,
    );
  }

  return (
    <div className={`space-y-3 ${readOnly ? 'select-none' : ''} ${className}`}>
      {blocks}
    </div>
  );
}
