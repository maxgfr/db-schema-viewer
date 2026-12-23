"use client";

import { useState, useCallback, useRef, useEffect, useId } from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";
import { useTranslation } from "@/lib/i18n/context";
import {
  Upload,
  X,
  Database,
  Code,
  Layers,
  Braces,
  FileText,
  Sparkles,
  ArrowLeft,
  Info,
} from "lucide-react";

interface SchemaUploadProps {
  onClose: () => void;
  onSQLParsed: (sql: string, fileName?: string, signal?: AbortSignal) => void | Promise<void>;
}

type SchemaFormat = "sql" | "drizzle" | "prisma" | "typeorm" | "dbml" | "auto";

interface FormatOption {
  id: SchemaFormat;
  labelKey: string;
  icon: typeof Database;
  descriptionKey: string;
  accepts: string;
  extensions: string;
  placeholderKey: string;
  example: string;
  synthesizedFileName: string | undefined;
}

const FORMAT_OPTIONS: FormatOption[] = [
  {
    id: "auto",
    labelKey: "upload.format.auto.label",
    icon: Sparkles,
    descriptionKey: "upload.format.auto.description",
    accepts: ".sql,.txt,.ts,.js,.prisma,.dbml,.json",
    extensions: ".sql, .txt, .ts, .js, .prisma, .dbml, .json",
    placeholderKey: "upload.format.auto.placeholder",
    example: "",
    synthesizedFileName: undefined,
  },
  {
    id: "sql",
    labelKey: "upload.format.sql.label",
    icon: Database,
    descriptionKey: "upload.format.sql.description",
    accepts: ".sql,.txt",
    extensions: ".sql, .txt",
    placeholderKey: "upload.format.sql.placeholder",
    example: `CREATE TABLE users (
  id SERIAL PRIMARY KEY,
  email VARCHAR(255) NOT NULL
);`,
    synthesizedFileName: "schema.sql",
  },
  {
    id: "drizzle",
    labelKey: "upload.format.drizzle.label",
    icon: Code,
    descriptionKey: "upload.format.drizzle.description",
    accepts: ".ts,.js",
    extensions: ".ts, .js",
    placeholderKey: "upload.format.drizzle.placeholder",
    example: `export const users = pgTable("users", {
  id: serial("id").primaryKey(),
  email: varchar("email", { length: 255 }).notNull(),
});`,
    synthesizedFileName: "schema.ts",
  },
  {
    id: "prisma",
    labelKey: "upload.format.prisma.label",
    icon: Layers,
    descriptionKey: "upload.format.prisma.description",
    accepts: ".prisma",
    extensions: ".prisma",
    placeholderKey: "upload.format.prisma.placeholder",
    example: `model User {
  id    Int    @id @default(autoincrement())
  email String @unique
}`,
    synthesizedFileName: "schema.prisma",
  },
  {
    id: "typeorm",
    labelKey: "upload.format.typeorm.label",
    icon: Braces,
    descriptionKey: "upload.format.typeorm.description",
    accepts: ".ts,.js",
    extensions: ".ts, .js",
    placeholderKey: "upload.format.typeorm.placeholder",
    example: `@Entity()
export class User {
  @PrimaryGeneratedColumn()
  id: number;
}`,
    synthesizedFileName: "schema.ts",
  },
  {
    id: "dbml",
    labelKey: "upload.format.dbml.label",
    icon: FileText,
    descriptionKey: "upload.format.dbml.description",
    accepts: ".dbml",
    extensions: ".dbml",
    placeholderKey: "upload.format.dbml.placeholder",
    example: `Table users {
  id integer [pk, increment]
  email varchar(255) [not null]
}`,
    synthesizedFileName: "schema.dbml",
  },
];

export function SchemaUpload({ onClose, onSQLParsed }: SchemaUploadProps) {
  const { t } = useTranslation();
  const [step, setStep] = useState<1 | 2>(1);
  const [selectedFormat, setSelectedFormat] = useState<SchemaFormat | null>(
    null,
  );
  const [pasteContent, setPasteContent] = useState("");
  const [isDragging, setIsDragging] = useState(false);
  const [showExample, setShowExample] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const importController = useRef<AbortController | null>(null);
  const [isImporting, setIsImporting] = useState(false);
  useEffect(() => () => importController.current?.abort(), []);
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => { onCloseRef.current = onClose; }, [onClose]);

  // Modal behaviour: take focus, close on Escape, give focus back to the opener.
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialogRef.current?.focus();
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.isComposing) onCloseRef.current();
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      if (opener?.isConnected) opener.focus();
    };
  }, []);

  const submit = useCallback(async (read: () => Promise<string>, fileName?: string) => {
    importController.current?.abort();
    const controller = new AbortController();
    importController.current = controller;
    setIsImporting(true);
    try {
      const content = await read();
      controller.signal.throwIfAborted();
      await onSQLParsed(content, fileName, controller.signal);
      controller.signal.throwIfAborted();
      onClose();
    } catch (error) {
      if (!controller.signal.aborted) toast.error(t("common.failedToParseSchema"), {
        description: error instanceof Error ? error.message : t("common.unknownError"),
      });
    } finally {
      if (importController.current === controller) setIsImporting(false);
    }
  }, [onSQLParsed, onClose, t]);

  const formatOption = selectedFormat
    ? FORMAT_OPTIONS.find((f) => f.id === selectedFormat)!
    : null;

  const handleFormatSelect = useCallback((format: SchemaFormat) => {
    setSelectedFormat(format);
    setStep(2);
    setPasteContent("");
    setShowExample(false);
  }, []);

  const handleBack = useCallback(() => {
    setStep(1);
    setSelectedFormat(null);
    setPasteContent("");
    setShowExample(false);
  }, []);

  const handleFile = useCallback((file: File) => {
    void submit(() => file.text(), file.name);
  }, [submit]);

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      setIsDragging(false);
      const file = e.dataTransfer.files[0];
      if (file) handleFile(file);
    },
    [handleFile],
  );

  const handlePaste = useCallback(() => {
    if (pasteContent.trim() && formatOption) {
      void submit(() => Promise.resolve(pasteContent), formatOption.synthesizedFileName);
    }
  }, [pasteContent, formatOption, submit]);

  const modalContent = (
    <>
      <div
        className="fixed inset-0 z-50 bg-gray-950/90 backdrop-blur-sm"
        // A click beside the dialog must not drop a pasted schema.
        onClick={() => { if (!pasteContent.trim()) onClose(); }}
      />
      <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center p-4">
        <div
          ref={dialogRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          tabIndex={-1}
          className="animate-scale-in pointer-events-auto w-full max-w-lg rounded-2xl border border-border bg-card shadow-2xl focus:outline-none"
          onClick={(e) => e.stopPropagation()}
        >
          {/* Header */}
          <div className="flex items-center justify-between border-b border-border px-6 py-4">
            <div className="flex items-center gap-3">
              {step === 2 && (
                <button
                  onClick={handleBack}
                  disabled={isImporting}
                  aria-label={t("project.back")}
                  className="rounded-lg p-1.5 transition-colors hover:bg-accent"
                >
                  <ArrowLeft className="h-4 w-4 text-muted-foreground" />
                </button>
              )}
              <div>
                <h2 id={titleId} className="text-lg font-bold text-foreground">
                  {t("upload.title")}
                </h2>
                <p className="text-xs text-muted-foreground">
                  {step === 1
                    ? t("upload.step1")
                    : t("upload.step2", { label: t(formatOption!.labelKey) })}
                </p>
              </div>
            </div>
            <button
              onClick={onClose}
              aria-label={t("upload.close")}
              className="rounded-lg p-2 transition-colors hover:bg-accent"
            >
              <X className="h-5 w-5 text-muted-foreground" />
            </button>
          </div>

          {isImporting && <p role="status" className="px-6 pt-4 text-sm text-muted-foreground">{t("project.importing")}</p>}
          {/* Content */}
          <div className="p-6">
            {step === 1 && (
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                {FORMAT_OPTIONS.map((format) => {
                  const Icon = format.icon;
                  return (
                    <button
                      key={format.id}
                      onClick={() => handleFormatSelect(format.id)}
                      className="group flex flex-col items-start gap-2 rounded-xl border border-border p-4 text-left transition-all hover:border-indigo-500/50 hover:bg-indigo-500/5"
                    >
                      <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-indigo-500/10 text-indigo-400 transition-colors group-hover:bg-indigo-500/20">
                        <Icon className="h-4.5 w-4.5" />
                      </div>
                      <div>
                        <p className="text-sm font-semibold text-foreground">
                          {t(format.labelKey)}
                        </p>
                        <p className="mt-0.5 line-clamp-2 text-[11px] leading-tight text-muted-foreground">
                          {t(format.descriptionKey)}
                        </p>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}

            {step === 2 && formatOption && (
              <div className="space-y-4">
                {/* Drag-and-drop zone */}
                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    setIsDragging(true);
                  }}
                  onDragLeave={() => setIsDragging(false)}
                  onDrop={handleDrop}
                  role="button"
                  tabIndex={0}
                  onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); fileInputRef.current?.click(); } }}
                  onClick={() => fileInputRef.current?.click()}
                  className={`flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed p-8 transition-colors ${
                    isDragging
                      ? "border-indigo-500 bg-indigo-500/10"
                      : "border-border hover:border-muted-foreground/50 hover:bg-accent/50"
                  }`}
                >
                  <Upload className="mb-2 h-6 w-6 text-muted-foreground" />
                  <p className="mb-1 text-sm font-medium text-foreground">
                    {t("upload.dropFile")}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {t("upload.accepted", { extensions: formatOption.extensions })}
                  </p>
                </div>
                {/* Outside the drop zone so its click does not bubble back into the zone. */}
                <input
                  ref={fileInputRef}
                  type="file"
                  accept={formatOption.accepts}
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    // Reset so choosing the same file again still fires a change.
                    e.target.value = "";
                    if (file) handleFile(file);
                  }}
                />

                {/* Paste section — always visible */}
                <div className="space-y-3">
                  {/* Example toggle */}
                  {formatOption.example && (
                    <div>
                      <button
                        type="button"
                        onClick={() => setShowExample(!showExample)}
                        aria-expanded={showExample}
                        className="inline-flex items-center gap-1.5 text-xs text-muted-foreground transition-colors hover:text-foreground"
                      >
                        <Info className="h-3.5 w-3.5" />
                        {showExample ? t("upload.hideExample") : t("upload.showExample")}
                      </button>
                      {showExample && (
                        <pre className="mt-2 overflow-x-auto rounded-lg border border-border bg-accent/50 p-3 font-mono text-[11px] leading-relaxed text-muted-foreground">
                          {formatOption.example}
                        </pre>
                      )}
                    </div>
                  )}
                  <textarea
                    aria-label={t("upload.title")}
                    value={pasteContent}
                    onChange={(e) => setPasteContent(e.target.value)}
                    placeholder={t(formatOption.placeholderKey)}
                    className="h-48 w-full resize-none rounded-xl border border-border bg-accent/50 p-4 font-mono text-sm text-foreground placeholder-muted-foreground focus:border-indigo-500 focus:outline-none"
                  />
                  <button
                    onClick={handlePaste}
                    disabled={!pasteContent.trim() || isImporting}
                    className="w-full rounded-xl bg-indigo-600 px-4 py-3 font-semibold text-white transition-all hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {isImporting ? t("project.importing") : t("upload.parseFormat", { format: t(formatOption.labelKey) })}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </>
  );

  return createPortal(modalContent, document.body);
}
