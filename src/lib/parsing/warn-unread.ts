import { toast } from "sonner";

const SHOWN = 5;

type Translate = (key: string, params?: Record<string, string | number>) => string;

/** The first statements that were not read, one short line each, and how many more there are. */
export function listUnread(statements: string[], t: Translate): string[] {
  const lines = statements.slice(0, SHOWN).map((statement) => {
    const line = statement.replace(/\s+/g, " ");
    return line.length > 90 ? `${line.slice(0, 90)}…` : line;
  });
  if (statements.length > SHOWN) lines.push(t("import.unreadMore", { count: statements.length - SHOWN }));
  return lines;
}

/** Says how many statements the diagram lacks, and which: an import must not look complete when it is not. */
export function warnUnread(statements: string[], t: Translate) {
  toast.warning(t("import.unread", { count: statements.length }), {
    id: "import-unread",
    description: listUnread(statements, t).join("\n"),
    descriptionClassName: "whitespace-pre-line break-words",
    duration: 60_000,
    closeButton: true,
  });
}
