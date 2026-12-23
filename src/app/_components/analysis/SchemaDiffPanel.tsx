"use client";

import { useState, useCallback, useRef, useEffect } from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";
import { X, Upload, Plus, Minus, RefreshCw, ArrowRight, Brain, Loader2, TriangleAlert } from "lucide-react";
import { useTranslation } from "@/lib/i18n/context";
import type { Diagram } from "db-schema-toolkit";
import { diffSchemas, type SchemaDiff, type TableDiff, type FieldDiff } from "db-schema-toolkit/analysis";
import { parseSchemaInput } from "@/lib/parsing/parse-input";
import { listUnread } from "@/lib/parsing/warn-unread";
import { isConfigured } from "llm-connect";
import { loadAISettings } from "@/lib/storage/ai-settings";
import { querySchema, schemaToPromptContext } from "db-schema-toolkit/ai";
import { MarkdownContent } from "../shared/MarkdownContent";

interface SchemaDiffPanelProps {
  currentDiagram: Diagram;
  onClose: () => void;
}

function FieldDiffRow({ diff }: { diff: FieldDiff }) {
  const { t } = useTranslation();
  return (
    <div className="ml-4 rounded-lg border border-amber-500/20 bg-amber-500/5 p-2">
      <div className="text-xs font-medium text-amber-400">{diff.fieldName}</div>
      {diff.changes.map((change, i) => (
        <div key={i} className="mt-1 flex items-center gap-2 text-xs text-muted-foreground">
          <span className="font-mono">{change.property}:</span>
          <span className="text-red-400 line-through">{change.oldValue || t("diff.empty")}</span>
          <ArrowRight className="h-3 w-3" />
          <span className="text-emerald-400">{change.newValue || t("diff.empty")}</span>
        </div>
      ))}
    </div>
  );
}

function TableDiffCard({ diff }: { diff: TableDiff }) {
  const { t } = useTranslation();
  return (
    <div className="rounded-xl border border-border bg-card/50 p-4">
      <div className="flex items-center gap-2">
        <RefreshCw className="h-4 w-4 text-amber-400" />
        <span className="font-medium text-foreground">{diff.tableName}</span>
      </div>

      {diff.addedFields.length > 0 && (
        <div className="mt-2 space-y-1">
          {diff.addedFields.map((f) => (
            <div key={f} className="ml-4 flex items-center gap-2 text-xs text-emerald-400">
              <Plus className="h-3 w-3" /> {f}
            </div>
          ))}
        </div>
      )}

      {diff.removedFields.length > 0 && (
        <div className="mt-2 space-y-1">
          {diff.removedFields.map((f) => (
            <div key={f} className="ml-4 flex items-center gap-2 text-xs text-red-400">
              <Minus className="h-3 w-3" /> {f}
            </div>
          ))}
        </div>
      )}

      {diff.modifiedFields.length > 0 && (
        <div className="mt-2 space-y-2">
          {diff.modifiedFields.map((fd) => (
            <FieldDiffRow key={fd.fieldName} diff={fd} />
          ))}
        </div>
      )}

      {diff.addedIndexes.length > 0 && (
        <div className="mt-2 space-y-1">
          {diff.addedIndexes.map((idx) => (
            <div key={idx} className="ml-4 flex items-center gap-2 text-xs text-emerald-400">
              <Plus className="h-3 w-3" /> {t("diff.index", { name: idx })}
            </div>
          ))}
        </div>
      )}

      {diff.removedIndexes.length > 0 && (
        <div className="mt-2 space-y-1">
          {diff.removedIndexes.map((idx) => (
            <div key={idx} className="ml-4 flex items-center gap-2 text-xs text-red-400">
              <Minus className="h-3 w-3" /> {t("diff.index", { name: idx })}
            </div>
          ))}
        </div>
      )}

      {[...diff.addedChecks, ...diff.removedChecks].length > 0 && (
        <div className="mt-2 space-y-1 font-mono">
          {diff.addedChecks.map((check) => (
            <div key={`+${check}`} className="ml-4 flex items-center gap-2 text-xs text-emerald-400">
              <Plus className="h-3 w-3 shrink-0" /> {check}
            </div>
          ))}
          {diff.removedChecks.map((check) => (
            <div key={`-${check}`} className="ml-4 flex items-center gap-2 text-xs text-red-400">
              <Minus className="h-3 w-3 shrink-0" /> {check}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** The diff's counts in the interface language (the toolkit's summary is English). */
function diffSummaryText(diff: SchemaDiff, incomplete: boolean, t: (key: string, params?: Record<string, string | number>) => string): string {
  const counts: [string, number][] = [
    ["diff.addedTables", diff.addedTables.length],
    ["diff.removedTables", diff.removedTables.length],
    ["diff.modifiedTables", diff.modifiedTables.length],
    ["diff.addedRelationships", diff.addedRelationships.length],
    ["diff.removedRelationships", diff.removedRelationships.length],
  ];
  const parts = counts.filter(([, n]) => n > 0).map(([key, n]) => `${t(key)}: ${n}`);
  return parts.length > 0 ? parts.join(" · ") : t(incomplete ? "diff.noKnownDifference" : "diff.identical");
}

export function SchemaDiffPanel({ currentDiagram, onClose }: SchemaDiffPanelProps) {
  const { t } = useTranslation();
  const [diff, setDiff] = useState<SchemaDiff | null>(null);
  /** Statements of the compared file that were not read: with any, the comparison is not complete. */
  const [unread, setUnread] = useState<string[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const [aiAnalysis, setAiAnalysis] = useState("");
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const newDiagramRef = useRef<Diagram | null>(null);
  const compareController = useRef<AbortController | null>(null);
  const aiController = useRef<AbortController | null>(null);
  const [isComparing, setIsComparing] = useState(false);
  useEffect(() => () => { compareController.current?.abort(); aiController.current?.abort(); }, []);

  // Move focus into the dialog and give it back to the opener when it closes.
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialogRef.current?.focus();
    return () => {
      if (opener?.isConnected) opener.focus();
    };
  }, []);

  const handleAIAnalysis = useCallback(async () => {
    if (!diff || !newDiagramRef.current) return;
    const settings = await loadAISettings();
    if (!settings || !isConfigured(settings)) {
      toast.error(t("common.noAiConfigured"), {
        description: t("common.noAiConfiguredDesc"),
      });
      return;
    }

    aiController.current?.abort();
    const controller = new AbortController();
    aiController.current = controller;
    setIsAnalyzing(true);
    setAiAnalysis("");

    // Each change with its old and new value, and the whole new schema: with
    // field names alone the model cannot tell what a migration does
    const diffSummary = [
      diff.summary,
      unread.length > 0 ? `This comparison is incomplete: ${unread.length} statement(s) of the new schema could not be read. What they create can wrongly appear as removed.` : "",
      diff.addedTables.length > 0 ? `Added tables: ${diff.addedTables.join(", ")}` : "",
      diff.removedTables.length > 0 ? `Removed tables: ${diff.removedTables.join(", ")}` : "",
      ...diff.modifiedTables.map((t) => {
        const parts = [`Modified ${t.tableName}:`];
        if (t.addedFields.length > 0) parts.push(`  added fields: ${t.addedFields.join(", ")}`);
        if (t.removedFields.length > 0) parts.push(`  removed fields: ${t.removedFields.join(", ")}`);
        for (const f of t.modifiedFields)
          parts.push(`  changed ${f.fieldName}: ${f.changes.map((c) => `${c.property} ${c.oldValue || "(none)"} -> ${c.newValue || "(none)"}`).join("; ")}`);
        if (t.addedIndexes.length > 0) parts.push(`  added indexes: ${t.addedIndexes.join(", ")}`);
        if (t.removedIndexes.length > 0) parts.push(`  removed indexes: ${t.removedIndexes.join(", ")}`);
        if (t.addedChecks.length > 0) parts.push(`  added checks: ${t.addedChecks.join(", ")}`);
        if (t.removedChecks.length > 0) parts.push(`  removed checks: ${t.removedChecks.join(", ")}`);
        return parts.join("\n");
      }),
      ...diff.addedRelationships.map((r) => `Added relationship: ${r.sourceTable}.${r.sourceField} -> ${r.targetTable}.${r.targetField} (${r.cardinality})`),
      ...diff.removedRelationships.map((r) => `Removed relationship: ${r.sourceTable}.${r.sourceField} -> ${r.targetTable}.${r.targetField} (${r.cardinality})`),
    ].filter(Boolean).join("\n");
    const newSchema = schemaToPromptContext(newDiagramRef.current);

    try {
      await querySchema(
        settings,
        currentDiagram,
        `I'm comparing two versions of my schema. The current one is above; here is the diff to the new one:\n\n${diffSummary}\n\nNEW SCHEMA:\n${newSchema}\n\nPlease:\n1. Evaluate if this migration is safe\n2. Identify potential data loss risks\n3. Suggest the migration order\n4. Flag any breaking changes`,
        (chunk) => { if (!controller.signal.aborted) setAiAnalysis((prev) => prev + chunk); },
        () => { if (aiController.current === controller) setIsAnalyzing(false); },
        [],
        controller.signal,
      );
    } catch {
      if (aiController.current === controller) setIsAnalyzing(false);
      if (!controller.signal.aborted) toast.error(t("diff.aiAnalysisFailed"));
    }
  }, [diff, unread, currentDiagram, t]);

  const handleFile = useCallback(async (file: File) => {
    compareController.current?.abort();
    aiController.current?.abort();
    setIsAnalyzing(false);
    const controller = new AbortController();
    compareController.current = controller;
    setIsComparing(true);
    try {
      const content = await file.text();
      controller.signal.throwIfAborted();
      let missing: string[] = [];
      const project = await parseSchemaInput(content, file.name, controller.signal, (statements) => { missing = statements; });
      controller.signal.throwIfAborted();
      newDiagramRef.current = project.diagram;
      const result = diffSchemas(currentDiagram, project.diagram);
      setDiff(result);
      setUnread(missing);
      setAiAnalysis("");
      // The panel lists the missing statements for as long as it shows the comparison
      if (!missing.length) toast.success(diffSummaryText(result, false, t));
    } catch (error) {
      if (!controller.signal.aborted) toast.error(t("diff.failedToParse"), { description: error instanceof Error ? error.message : undefined });
    } finally { if (compareController.current === controller) setIsComparing(false); }
  }, [currentDiagram, t]);

  const handleCompareAnother = useCallback(() => {
    aiController.current?.abort();
    aiController.current = null;
    setIsAnalyzing(false);
    setDiff(null);
    setUnread([]);
    setAiAnalysis("");
  }, []);

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      setIsDragging(false);
      const file = e.dataTransfer.files[0];
      if (file) handleFile(file);
    },
    [handleFile]
  );

  const noChanges =
    diff &&
    diff.addedTables.length === 0 &&
    diff.removedTables.length === 0 &&
    diff.modifiedTables.length === 0 &&
    diff.addedRelationships.length === 0 &&
    diff.removedRelationships.length === 0;

  const modalContent = (
    <>
      <div
        className="fixed inset-0 z-50 bg-gray-950/90 backdrop-blur-sm"
        onClick={onClose}
      />
      <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center p-4">
        <div
          ref={dialogRef}
          role="dialog"
          aria-modal="true"
          aria-labelledby="schema-diff-title"
          tabIndex={-1}
          className="animate-scale-in pointer-events-auto w-full max-w-lg max-h-[80vh] flex flex-col rounded-2xl border border-border bg-card shadow-2xl focus:outline-none"
          onClick={(e) => e.stopPropagation()}
        >
          {/* Header */}
          <div className="flex items-center justify-between border-b border-border px-6 py-4">
            <h2 id="schema-diff-title" className="text-lg font-bold text-foreground">{t("diff.title")}</h2>
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-2 hover:bg-accent"
              aria-label={t("diff.close")}
              title={t("diff.close")}
            >
              <X className="h-5 w-5 text-muted-foreground" />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-6 space-y-4">
            {isComparing && <p role="status">{t("project.importing")}</p>}
            {!diff ? (
              <>
                <p className="text-sm text-muted-foreground">
                  {t("diff.uploadDesc")}
                </p>
                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    setIsDragging(true);
                  }}
                  onDragLeave={() => setIsDragging(false)}
                  onDrop={handleDrop}
                  onClick={() => fileInputRef.current?.click()}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      fileInputRef.current?.click();
                    }
                  }}
                  role="button"
                  tabIndex={0}
                  aria-describedby="schema-diff-formats"
                  className={`flex cursor-pointer flex-col items-center justify-center rounded-xl border-2 border-dashed p-10 transition-colors ${
                    isDragging
                      ? "border-indigo-500 bg-indigo-500/10"
                      : "border-border hover:border-muted-foreground/50 hover:bg-accent/50"
                  }`}
                >
                  <Upload className="mb-3 h-8 w-8 text-muted-foreground" />
                  <p className="text-sm font-medium text-foreground">
                    {t("diff.dropFile")}
                  </p>
                  <p id="schema-diff-formats" className="mt-1 text-xs text-muted-foreground">
                    {t("diff.acceptedFormats")}
                  </p>
                </div>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".sql,.txt,.ts,.js,.prisma,.dbml,.json"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    // Reset so choosing the same file again still fires a change event.
                    e.target.value = "";
                    if (file) handleFile(file);
                  }}
                />
              </>
            ) : (
              <>
                {unread.length > 0 && (
                  <div role="alert" className="flex gap-3 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3">
                    <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
                    <div className="min-w-0 space-y-2 text-sm text-foreground">
                      <p>{t("diff.incomplete", { count: unread.length })}</p>
                      <ul className="space-y-1 font-mono text-xs text-muted-foreground">
                        {listUnread(unread, t).map((line, i) => <li key={i} className="break-words">{line}</li>)}
                      </ul>
                    </div>
                  </div>
                )}

                <div className="rounded-lg border border-indigo-500/30 bg-indigo-500/10 px-4 py-3">
                  <p className="text-sm font-medium text-indigo-600 dark:text-indigo-300">{diffSummaryText(diff, unread.length > 0, t)}</p>
                </div>

                {noChanges && unread.length === 0 && (
                  <p className="text-center text-sm text-muted-foreground py-6">
                    {t("diff.identical")}
                  </p>
                )}

                {diff.addedTables.length > 0 && (
                  <div className="space-y-2">
                    <h3 className="text-xs font-medium uppercase text-emerald-400 tracking-wider">
                      {t("diff.addedTables")}
                    </h3>
                    {diff.addedTables.map((t) => (
                      <div key={t} className="flex items-center gap-2 rounded-lg border border-emerald-500/20 bg-emerald-500/5 px-3 py-2 text-sm text-emerald-400">
                        <Plus className="h-4 w-4" /> {t}
                      </div>
                    ))}
                  </div>
                )}

                {diff.removedTables.length > 0 && (
                  <div className="space-y-2">
                    <h3 className="text-xs font-medium uppercase text-red-400 tracking-wider">
                      {t("diff.removedTables")}
                    </h3>
                    {diff.removedTables.map((t) => (
                      <div key={t} className="flex items-center gap-2 rounded-lg border border-red-500/20 bg-red-500/5 px-3 py-2 text-sm text-red-400">
                        <Minus className="h-4 w-4" /> {t}
                      </div>
                    ))}
                  </div>
                )}

                {diff.modifiedTables.length > 0 && (
                  <div className="space-y-2">
                    <h3 className="text-xs font-medium uppercase text-amber-400 tracking-wider">
                      {t("diff.modifiedTables")}
                    </h3>
                    {diff.modifiedTables.map((td) => (
                      <TableDiffCard key={td.tableName} diff={td} />
                    ))}
                  </div>
                )}

                {diff.addedRelationships.length > 0 && (
                  <div className="space-y-2">
                    <h3 className="text-xs font-medium uppercase text-emerald-400 tracking-wider">
                      {t("diff.addedRelationships")}
                    </h3>
                    {diff.addedRelationships.map((r, i) => (
                      <div key={i} className="flex items-center gap-2 rounded-lg border border-emerald-500/20 bg-emerald-500/5 px-3 py-2 text-xs text-emerald-400">
                        <Plus className="h-3 w-3" />
                        {r.sourceTable}.{r.sourceField} → {r.targetTable}.{r.targetField}
                        <span className="ml-auto text-muted-foreground">{r.cardinality}</span>
                      </div>
                    ))}
                  </div>
                )}

                {diff.removedRelationships.length > 0 && (
                  <div className="space-y-2">
                    <h3 className="text-xs font-medium uppercase text-red-400 tracking-wider">
                      {t("diff.removedRelationships")}
                    </h3>
                    {diff.removedRelationships.map((r, i) => (
                      <div key={i} className="flex items-center gap-2 rounded-lg border border-red-500/20 bg-red-500/5 px-3 py-2 text-xs text-red-400">
                        <Minus className="h-3 w-3" />
                        {r.sourceTable}.{r.sourceField} → {r.targetTable}.{r.targetField}
                        <span className="ml-auto text-muted-foreground">{r.cardinality}</span>
                      </div>
                    ))}
                  </div>
                )}

                {!aiAnalysis && !isAnalyzing && !noChanges && (
                  <button
                    onClick={handleAIAnalysis}
                    className="flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 py-2.5 text-sm font-semibold text-white hover:bg-indigo-500"
                  >
                    <Brain className="h-4 w-4" />
                    {t("diff.analyzeWithAI")}
                  </button>
                )}

                {isAnalyzing && (
                  <div className="flex items-center gap-2 rounded-xl border border-border bg-accent/50 px-4 py-3 text-sm text-muted-foreground">
                    <Loader2 className="h-4 w-4 animate-spin text-indigo-400" />
                    {t("diff.analyzingMigration")}
                  </div>
                )}

                {(aiAnalysis || isAnalyzing) && (
                  <div className="rounded-xl border border-border bg-accent/30 p-4 text-sm text-foreground">
                    <MarkdownContent content={aiAnalysis || "..."} />
                  </div>
                )}

                <button
                  onClick={handleCompareAnother}
                  className="w-full rounded-xl border border-border py-2.5 text-sm font-medium text-muted-foreground hover:bg-accent"
                >
                  {t("diff.compareAnother")}
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </>
  );

  return createPortal(modalContent, document.body);
}
