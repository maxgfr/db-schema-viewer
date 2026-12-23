import { toast } from "sonner";

const SHOWN = 5;

/** Says how many statements the diagram lacks, and which: an import must not look complete when it is not. */
export function warnUnread(statements: string[], t: (key: string, params?: Record<string, string | number>) => string) {
  const lines = statements.slice(0, SHOWN).map((statement) => {
    const line = statement.replace(/\s+/g, " ");
    return line.length > 90 ? `${line.slice(0, 90)}…` : line;
  });
  if (statements.length > SHOWN) lines.push(t("import.unreadMore", { count: statements.length - SHOWN }));
  toast.warning(t("import.unread", { count: statements.length }), {
    id: "import-unread",
    description: lines.join("\n"),
    descriptionClassName: "whitespace-pre-line break-words",
    duration: 60_000,
    closeButton: true,
  });
}
