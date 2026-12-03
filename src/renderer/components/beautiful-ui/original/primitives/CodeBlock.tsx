"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

/* ─────────────────────────────────────────────────────────
 * CODE BLOCK
 * Beautiful UI's line-numbered listing and unified diff. Adapted for Barn's
 * markdown renderer: the panel fills its available message width instead of
 * the gallery's fixed preview measure.
 * ───────────────────────────────────────────────────────── */

/* A single run of code within a diff row; `change` tints it as an add/del. */
export type CodePiece = { text: string; change?: "add" | "del" };
/* One row of a unified diff: old/new line numbers, its kind, and its pieces. */
export type DiffRow = {
  old: number | null;
  cur: number | null;
  type: "ctx" | "add" | "del";
  pieces: CodePiece[];
};
export type CodeBlockLabels = { copy: string; copied: string };

type Piece = CodePiece;

const HATCH = "repeating-linear-gradient(45deg, var(--red) 0, var(--red) 1.5px, transparent 1.5px, transparent 3px)";

/* Light syntax coloring — keywords/imports/conditionals, functions, strings & numbers. */
const KEYWORDS = new Set([
  "import", "from", "export", "default", "async", "await", "function", "const", "let", "var",
  "return", "if", "else", "elif", "for", "while", "new", "throw", "try", "catch", "except",
  "finally", "class", "def", "in", "is", "not", "and", "or", "with", "as", "pass", "raise",
  "yield", "lambda", "null", "true", "false", "none", "undefined", "interface", "type",
  "enum", "public", "private", "protected", "static", "implements", "extends",
]);
const TOKEN = /("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`[^`]*`|\b\d+(?:\.\d+)?\b|\b(?:import|from|export|default|async|await|function|const|let|var|return|if|else|elif|for|while|new|throw|try|catch|except|finally|class|def|in|is|not|and|or|with|as|pass|raise|yield|lambda|null|true|false|none|undefined|interface|type|enum|public|private|protected|static|implements|extends)\b|[A-Za-z_$][\w$]*(?=\s*\())/g;

function highlight(text: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  let last = 0;
  let key = 0;
  for (const match of text.matchAll(TOKEN)) {
    const index = match.index ?? 0;
    const token = match[0];
    if (index > last) nodes.push(<span key={key++}>{text.slice(last, index)}</span>);
    let color: string;
    let weight: number | undefined;
    if (/^["'`]/.test(token) || /^\d/.test(token)) color = "var(--orange)";
    else if (KEYWORDS.has(token.toLowerCase())) color = "var(--accent-ink)";
    else {
      color = "var(--ink)";
      weight = 500;
    }
    nodes.push(<span key={key++} style={{ color, fontWeight: weight }}>{token}</span>);
    last = index + token.length;
  }
  if (last < text.length) nodes.push(<span key={key++}>{text.slice(last)}</span>);
  return nodes;
}

function Pieces({ pieces }: { pieces: Piece[] }) {
  return (
    <>
      {pieces.map((piece, index) => {
        if (piece.change) {
          const add = piece.change === "add";
          return (
            <span
              key={index}
              className="rounded-[3px]"
              style={{
                background: `color-mix(in srgb, var(--${add ? "green" : "red"}) 18%, transparent)`,
                padding: "0 2px",
                margin: "0 -1px",
                boxDecorationBreak: "clone",
                WebkitBoxDecorationBreak: "clone",
              }}
            >
              {highlight(piece.text)}
            </span>
          );
        }
        return <span key={index}>{highlight(piece.text)}</span>;
      })}
    </>
  );
}

function CodeIcon() {
  return (
    <svg
      aria-hidden="true"
      width="15"
      height="15"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="shrink-0 text-ink-3"
    >
      <path d="m8 9-4 3 4 3M16 9l4 3-4 3M14 4l-4 16" />
    </svg>
  );
}

const DEFAULT_LABELS: CodeBlockLabels = { copy: "Copy code", copied: "Copied" };

export type CodeBlockProps = {
  /** Which view to render — "Code" (line-numbered listing) or "Diff". */
  variant?: string;
  /** The lines shown in the Code view. */
  lines?: string[];
  /** Raw text placed on the clipboard by Copy. Defaults to `lines` joined. */
  code?: string;
  /** The unified-diff rows shown in the Diff view. */
  diff?: DiffRow[];
  /** Filename or language label shown in the header. */
  filename?: string;
  /** Accessible and visible copy strings. */
  labels?: Partial<CodeBlockLabels>;
  className?: string;
  /** Called with the copied text after a successful copy. */
  onCopy?: (text: string) => void;
};

export default function CodeBlock({
  variant = "Code",
  lines = [],
  code,
  diff = [],
  filename = "Plain text",
  labels,
  className,
  onCopy,
}: CodeBlockProps) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | undefined>(undefined);
  const isDiff = variant === "Diff";
  const text = { ...DEFAULT_LABELS, ...labels };
  const raw = code ?? lines.join("\n");

  useEffect(() => () => {
    if (timerRef.current !== undefined) window.clearTimeout(timerRef.current);
  }, []);

  const copy = useCallback(() => {
    if (typeof navigator === "undefined" || navigator.clipboard === undefined) return;
    void navigator.clipboard.writeText(raw).then(() => {
      setCopied(true);
      onCopy?.(raw);
      if (timerRef.current !== undefined) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => setCopied(false), 1_500);
    }).catch(() => undefined);
  }, [onCopy, raw]);

  const added = diff.filter((row) => row.type === "add").length;
  const removed = diff.filter((row) => row.type === "del").length;

  return (
    <div
      className={`beautiful-ui-scope assistant-code-block w-full max-w-none overflow-hidden rounded-card bg-surface shadow-card${className ? ` ${className}` : ""}`}
      data-slot="beautiful-code-block"
    >
      <div className="flex h-10 items-center gap-2 border-b border-line px-3.5 text-[12.5px]">
        <span className="inline-flex min-w-0 items-center gap-[7px]">
          <CodeIcon />
          <span className="truncate font-mono leading-none text-ink">{filename}</span>
        </span>

        {isDiff ? (
          <span className="ml-auto inline-flex items-center gap-2 font-mono text-[12px] leading-none tabular-nums">
            <span className="text-green">+{added}</span>
            <span className="text-red">-{removed}</span>
          </span>
        ) : (
          <button
            type="button"
            aria-label={copied ? text.copied : text.copy}
            title={copied ? text.copied : text.copy}
            onClick={copy}
            className={`-mr-1 ml-auto flex h-7 items-center gap-1 rounded-[6px] px-1.5 text-[12px] font-medium transition-colors duration-100 hover:bg-hover ${copied ? "text-green" : "text-ink-3 hover:text-ink"}`}
          >
            {copied ? (
              <svg aria-hidden="true" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round"><path d="M20 6 9 17l-5-5" /></svg>
            ) : (
              <svg aria-hidden="true" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><rect x="9" y="9" width="12" height="12" rx="2.5" /><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" /></svg>
            )}
            <span>{copied ? text.copied : text.copy}</span>
          </button>
        )}
      </div>

      <div className="beautiful-code-block-body py-3 font-mono text-[12.5px] leading-[1.65] text-ink-2">
        {isDiff ? (
          <div className="relative">
            <span className="pointer-events-none absolute inset-y-0 left-5 w-px bg-line" />
            {diff.map((row, index) => {
              const add = row.type === "add";
              const del = row.type === "del";
              const num = del ? row.old : row.cur;
              return (
                <div
                  key={index}
                  className={`relative grid grid-cols-[20px_minmax(0,1fr)] items-start ${add ? "bg-green-tint" : del ? "bg-red-tint" : ""}`}
                >
                  {(add || del) && (
                    <span className="absolute inset-y-0 left-0 w-[3px]" style={{ background: add ? "var(--green)" : HATCH }} />
                  )}
                  <span className={`select-none text-center text-[11px] ${add ? "text-green" : del ? "text-red" : "text-ink-3"}`}>{num ?? ""}</span>
                  <code className="pr-3 pl-1 break-words whitespace-pre-wrap">
                    <Pieces pieces={row.pieces} />
                  </code>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="relative">
            <span className="pointer-events-none absolute inset-y-0 left-5 w-px bg-line" />
            {lines.map((line, index) => (
              <div key={index} className="grid grid-cols-[20px_minmax(0,1fr)] items-start">
                <span className="select-none text-center text-[11px] text-ink-3">{index + 1}</span>
                <code className="pr-3 pl-1 break-words whitespace-pre-wrap">{highlight(line)}</code>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
