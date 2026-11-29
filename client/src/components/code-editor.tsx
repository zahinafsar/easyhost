import { Fragment, type KeyboardEvent, type ReactNode } from "react";
import { cn } from "@/lib/utils";

const INSTRUCTIONS = new Set([
  "FROM",
  "RUN",
  "CMD",
  "LABEL",
  "MAINTAINER",
  "EXPOSE",
  "ENV",
  "ADD",
  "COPY",
  "ENTRYPOINT",
  "VOLUME",
  "USER",
  "WORKDIR",
  "ARG",
  "ONBUILD",
  "STOPSIGNAL",
  "HEALTHCHECK",
  "SHELL",
  "AS",
]);

const TOKEN = /("(?:[^"\\]|\\.)*"?|'[^']*'?|\$\{[^}]*\}?|\$[A-Za-z_][A-Za-z0-9_]*|--[A-Za-z][\w-]*|[A-Za-z]+|\s+|.)/g;

const highlightEnvLine = (line: string): ReactNode => {
  if (/^\s*#/.test(line)) {
    return <span className="text-muted-foreground italic">{line}</span>;
  }
  const match = /^(\s*)(export\s+)?([^=\s]+)(\s*=)(.*)$/.exec(line);
  if (!match) {
    return line;
  }
  return (
    <>
      {match[1]}
      {match[2] && <span className="text-violet-700 dark:text-violet-400">{match[2]}</span>}
      <span className="font-semibold text-sky-700 dark:text-sky-400">{match[3]}</span>
      <span className="text-muted-foreground">{match[4]}</span>
      <span className="text-amber-700 dark:text-amber-300">{match[5]}</span>
    </>
  );
};

const highlightDockerfileLine = (line: string, continued: boolean): ReactNode => {
  if (/^\s*#/.test(line)) {
    return <span className="text-muted-foreground italic">{line}</span>;
  }
  const parts: ReactNode[] = [];
  let first = !continued;
  let index = 0;
  for (const match of line.matchAll(TOKEN)) {
    const token = match[0];
    let className = "";
    if (token.startsWith('"') || token.startsWith("'")) {
      className = "text-amber-700 dark:text-amber-300";
    } else if (token.startsWith("$")) {
      className = "text-emerald-700 dark:text-emerald-400";
    } else if (token.startsWith("--")) {
      className = "text-violet-700 dark:text-violet-400";
    } else if (/^[A-Za-z]+$/.test(token) && INSTRUCTIONS.has(token.toUpperCase()) && (first || token.toUpperCase() === "AS")) {
      className = "font-semibold text-sky-700 dark:text-sky-400";
    }
    if (!/^\s+$/.test(token)) {
      first = false;
    }
    if (className) {
      parts.push(
        <span key={index} className={className}>
          {token}
        </span>,
      );
    } else {
      parts.push(<Fragment key={index}>{token}</Fragment>);
    }
    index += 1;
  }
  return parts;
};

export type CodeEditorLanguage = "dockerfile" | "dotenv";

const highlight = (language: CodeEditorLanguage, lines: string[], index: number) => {
  if (language === "dotenv") {
    return highlightEnvLine(lines[index]);
  }
  return highlightDockerfileLine(lines[index], index > 0 && lines[index - 1].trimEnd().endsWith("\\"));
};

export const CodeEditor = ({
  value,
  onChange,
  onSave,
  language,
  placeholder,
  label,
  autoFocus,
  className,
}: {
  value: string;
  onChange: (value: string) => void;
  onSave?: () => void;
  language: CodeEditorLanguage;
  placeholder?: string;
  label: string;
  autoFocus?: boolean;
  className?: string;
}) => {
  const lines = value.split("\n");

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
      event.preventDefault();
      onSave?.();
      return;
    }
    if (event.key === "Tab" && !event.shiftKey) {
      event.preventDefault();
      const target = event.currentTarget;
      const start = target.selectionStart;
      const end = target.selectionEnd;
      onChange(`${value.slice(0, start)}  ${value.slice(end)}`);
      requestAnimationFrame(() => {
        target.selectionStart = start + 2;
        target.selectionEnd = start + 2;
      });
    }
  };

  return (
    <div className={cn("overflow-auto bg-surface font-mono text-[13px] leading-6 dark:bg-surface-2", className)}>
      <div className="flex min-h-full min-w-max">
        <div aria-hidden className="sticky left-0 z-10 shrink-0 select-none border-r border-border bg-inherit py-3 pr-3 pl-4 text-right text-muted-foreground/60">
          {lines.map((_, index) => (
            <div key={index}>{index + 1}</div>
          ))}
        </div>
        <div className="grid min-w-0 flex-1">
          <pre aria-hidden className="pointer-events-none m-0 px-4 py-3 whitespace-pre text-foreground [grid-area:1/1]">
            {lines.map((_, index) => (
              <div key={index}>
                {highlight(language, lines, index)}
                {"\n"}
              </div>
            ))}
          </pre>
          <textarea
            value={value}
            onChange={(event) => onChange(event.target.value)}
            onKeyDown={onKeyDown}
            wrap="off"
            spellCheck={false}
            autoCapitalize="off"
            autoComplete="off"
            autoCorrect="off"
            aria-label={label}
            placeholder={placeholder}
            autoFocus={autoFocus}
            className="m-0 h-full w-full resize-none overflow-hidden border-0 bg-transparent px-4 py-3 whitespace-pre text-transparent caret-foreground outline-none [grid-area:1/1] selection:bg-accent-green/25 placeholder:text-muted-foreground"
          />
        </div>
      </div>
    </div>
  );
};
