"use client";

import { useState, useMemo, useCallback, useRef, useEffect } from "react";
import { toast } from "sonner";
import { useTranslation } from "@/lib/i18n/context";
import {
  Download,
  Sparkles,
  Loader2,
  Send,
  X,
  BarChart3,
  TrendingUp,
  PieChart as PieChartIcon,
  ScatterChart as ScatterIcon,
  AreaChart as AreaIcon,
  RotateCcw,
} from "lucide-react";
import {
  BarChart,
  Bar,
  LineChart,
  Line,
  PieChart,
  Pie,
  Cell,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
  ScatterChart,
  Scatter,
  AreaChart,
  Area,
} from "recharts";
import type { ParsedDumpTable } from "db-schema-toolkit/data";
import { inferColumnTypes } from "db-schema-toolkit/data";
import { isConfigured } from "llm-connect";
import { loadAISettings } from "@/lib/storage/ai-settings";
import {
  suggestCharts,
  generateCustomChart,
  type ChartSuggestion,
} from "db-schema-toolkit/ai";
import { useDataExplorer, type ChartType, type Aggregation } from "./DataExplorerContext";

interface DataChartsProps {
  table: ParsedDumpTable;
}

const COLORS = [
  "#6366f1",
  "#8b5cf6",
  "#ec4899",
  "#f43f5e",
  "#ef4444",
  "#f97316",
  "#eab308",
  "#22c55e",
  "#14b8a6",
  "#06b6d4",
];

// Suggestions carry no id; tag each object once so React keys survive removals and reorders.
const suggestionKeys = new WeakMap<ChartSuggestion, string>();
let nextSuggestionKey = 0;
function suggestionKey(suggestion: ChartSuggestion): string {
  let key = suggestionKeys.get(suggestion);
  if (!key) {
    key = `suggestion-${nextSuggestionKey++}`;
    suggestionKeys.set(suggestion, key);
  }
  return key;
}

const CHART_TYPE_ICONS: Record<ChartType, typeof BarChart3> = {
  bar: BarChart3,
  line: TrendingUp,
  pie: PieChartIcon,
  scatter: ScatterIcon,
  area: AreaIcon,
};

function useThemeColors() {
  const [isLight, setIsLight] = useState(false);

  useEffect(() => {
    const check = () => {
      setIsLight(document.documentElement.classList.contains("light"));
    };
    check();
    const observer = new MutationObserver(check);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });
    return () => observer.disconnect();
  }, []);

  return {
    grid: isLight ? "#d1d5db" : "#334155",
    axis: isLight ? "#4b5563" : "#94a3b8",
    tooltipBg: isLight ? "#ffffff" : "#1e293b",
    tooltipBorder: isLight ? "#d1d5db" : "#334155",
    tooltipLabel: isLight ? "#111827" : "#f8fafc",
  };
}

/* ---------- Chart data processing ---------- */

type ChartPoint = { x: string; y: number | null };

/** Null for a missing or unreadable number, which is not zero. */
function toNumber(value: ParsedDumpTable["rows"][number][string] | undefined): number | null {
  if (value === null || value === undefined || String(value).trim() === "") return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

/** Like SQL: an aggregate leaves the missing numbers out, and has no value when they all are; `count` counts rows. */
export function processChartData(
  table: ParsedDumpTable,
  xCol: string,
  yCol: string,
  aggregation: Aggregation,
): ChartPoint[] {
  if (!xCol || !yCol) return [];

  if (aggregation === "none") {
    return table.rows.map((row) => ({
      x: String(row[xCol] ?? ""),
      y: toNumber(row[yCol]),
    }));
  }

  const groups = new Map<string, { rows: number; vals: number[] }>();
  for (const row of table.rows) {
    const key = String(row[xCol] ?? "");
    let group = groups.get(key);
    if (!group) groups.set(key, (group = { rows: 0, vals: [] }));
    group.rows++;
    const val = toNumber(row[yCol]);
    if (val !== null) group.vals.push(val);
  }

  return Array.from(groups.entries()).map(([key, { rows, vals }]) => {
    if (aggregation === "count") return { x: key, y: rows };
    if (vals.length === 0) return { x: key, y: null };
    let y: number;
    switch (aggregation) {
      case "sum":
        y = vals.reduce((a, b) => a + b, 0);
        break;
      case "avg":
        y = vals.reduce((a, b) => a + b, 0) / vals.length;
        break;
      case "min":
        y = vals.reduce((a, b) => Math.min(a, b), Infinity);
        break;
      case "max":
        y = vals.reduce((a, b) => Math.max(a, b), -Infinity);
        break;
      default:
        y = vals[0] ?? 0;
    }
    return { x: key, y: Math.round(y * 100) / 100 };
  });
}

/* ---------- Single chart renderer ---------- */

function ChartRenderer({
  data,
  chartType,
  theme,
}: {
  data: ChartPoint[];
  chartType: ChartType;
  theme: ReturnType<typeof useThemeColors>;
}) {
  const tooltipStyle = {
    backgroundColor: theme.tooltipBg,
    border: `1px solid ${theme.tooltipBorder}`,
    borderRadius: "8px",
  };

  // Neither a slice nor a dot stands for a missing number
  const known = data.filter((point) => point.y !== null);

  return (
    <ResponsiveContainer width="100%" height="100%">
      {chartType === "bar" ? (
        <BarChart data={data}>
          <CartesianGrid strokeDasharray="3 3" stroke={theme.grid} />
          <XAxis dataKey="x" stroke={theme.axis} tick={{ fontSize: 11 }} />
          <YAxis stroke={theme.axis} tick={{ fontSize: 11 }} />
          <Tooltip
            contentStyle={tooltipStyle}
            labelStyle={{ color: theme.tooltipLabel }}
          />
          <Bar dataKey="y" fill="#6366f1" radius={[4, 4, 0, 0]} />
        </BarChart>
      ) : chartType === "line" ? (
        <LineChart data={data}>
          <CartesianGrid strokeDasharray="3 3" stroke={theme.grid} />
          <XAxis dataKey="x" stroke={theme.axis} tick={{ fontSize: 11 }} />
          <YAxis stroke={theme.axis} tick={{ fontSize: 11 }} />
          <Tooltip contentStyle={tooltipStyle} />
          <Line
            type="monotone"
            dataKey="y"
            stroke="#6366f1"
            strokeWidth={2}
            dot={{ fill: "#6366f1" }}
          />
        </LineChart>
      ) : chartType === "pie" ? (
        <PieChart>
          <Pie
            data={known}
            dataKey="y"
            nameKey="x"
            cx="50%"
            cy="50%"
            outerRadius={80}
            label
          >
            {known.map((_, i) => (
              <Cell key={i} fill={COLORS[i % COLORS.length]} />
            ))}
          </Pie>
          <Tooltip contentStyle={tooltipStyle} />
        </PieChart>
      ) : chartType === "scatter" ? (
        <ScatterChart>
          <CartesianGrid strokeDasharray="3 3" stroke={theme.grid} />
          <XAxis dataKey="x" stroke={theme.axis} tick={{ fontSize: 11 }} />
          <YAxis dataKey="y" stroke={theme.axis} tick={{ fontSize: 11 }} />
          <Tooltip contentStyle={tooltipStyle} />
          <Scatter data={known} fill="#6366f1" />
        </ScatterChart>
      ) : (
        <AreaChart data={data}>
          <CartesianGrid strokeDasharray="3 3" stroke={theme.grid} />
          <XAxis dataKey="x" stroke={theme.axis} tick={{ fontSize: 11 }} />
          <YAxis stroke={theme.axis} tick={{ fontSize: 11 }} />
          <Tooltip contentStyle={tooltipStyle} />
          <Area
            type="monotone"
            dataKey="y"
            stroke="#6366f1"
            fill="#6366f1"
            fillOpacity={0.2}
          />
        </AreaChart>
      )}
    </ResponsiveContainer>
  );
}

/* ---------- Main component ---------- */

export function DataCharts({ table }: DataChartsProps) {
  const { t } = useTranslation();
  const { chartStates, updateChartState } = useDataExplorer();
  const theme = useThemeColors();
  const chartContainerRef = useRef<HTMLDivElement>(null);

  // Local loading state (transient, not persisted)
  const [isLoadingAI, setIsLoadingAI] = useState(false);
  const [isLoadingCustom, setIsLoadingCustom] = useState(false);

  const columnTypes = useMemo(
    () => inferColumnTypes(table.columns, table.rows),
    [table],
  );

  const numericCols = table.columns.filter((c) => columnTypes[c] === "number");
  const categoryCols = table.columns.filter(
    (c) => columnTypes[c] !== "number",
  );

  // Read per-table chart state from context, falling back to sensible defaults
  const cs = chartStates[table.name];
  const chartType = cs?.chartType ?? "bar";
  const xCol =
    cs?.xCol && table.columns.includes(cs.xCol)
      ? cs.xCol
      : (categoryCols[0] ?? table.columns[0] ?? "");
  const yCol =
    cs?.yCol && table.columns.includes(cs.yCol)
      ? cs.yCol
      : (numericCols[0] ?? table.columns[1] ?? "");
  const aggregation = cs?.aggregation ?? "sum";
  const aiSuggestions = cs?.aiSuggestions ?? [];
  const activeTab = cs?.activeTab ?? "manual";
  const customPrompt = cs?.customPrompt ?? "";

  // Convenience updaters
  const update = useCallback(
    (patch: Parameters<typeof updateChartState>[1]) =>
      updateChartState(table.name, patch),
    [table.name, updateChartState],
  );

  const manualChartData = useMemo(
    () => processChartData(table, xCol, yCol, aggregation),
    [table, xCol, yCol, aggregation],
  );

  const handleExportPNG = useCallback(async () => {
    const el = chartContainerRef.current;
    if (!el) return;
    try {
      const { toPng } = await import("html-to-image");
      const dataUrl = await toPng(el, { pixelRatio: 2 });
      const link = document.createElement("a");
      link.download = `chart-${table.name}.png`;
      link.href = dataUrl;
      link.click();
      toast.success(t("charts.exportedAsPng"));
    } catch {
      toast.error(t("charts.failedToExport"));
    }
  }, [table.name, t]);

  const suggestionsController = useRef<AbortController | null>(null);
  const customController = useRef<AbortController | null>(null);
  useEffect(() => {
    setIsLoadingAI(false);
    setIsLoadingCustom(false);
    return () => { suggestionsController.current?.abort(); customController.current?.abort(); };
  }, [table]);

  const handleSuggestCharts = useCallback(async () => {
    const settings = await loadAISettings();
    if (!settings || !isConfigured(settings)) {
      toast.error(t("common.noAiConfigured"), {
        description: t("common.noAiConfiguredDesc"),
      });
      return;
    }

    suggestionsController.current?.abort();
    const controller = new AbortController();
    suggestionsController.current = controller;
    setIsLoadingAI(true);
    try {
      const suggestions = await suggestCharts(settings, table, columnTypes, controller.signal);
      if (controller.signal.aborted) return;
      if (suggestions.length === 0) {
        toast.warning(t("charts.noSuggestions"));
      } else {
        update({ aiSuggestions: suggestions });
        toast.success(t("charts.suggestionsGenerated", { count: suggestions.length }));
      }
    } catch (err) {
      if (!controller.signal.aborted) toast.error(
        err instanceof Error ? err.message : t("charts.failedToGenerateSuggestions"),
      );
    } finally {
      if (suggestionsController.current === controller) setIsLoadingAI(false);
    }
  }, [table, columnTypes, update, t]);

  const handleCustomChart = useCallback(async () => {
    if (!customPrompt.trim()) return;

    const settings = await loadAISettings();
    if (!settings || !isConfigured(settings)) {
      toast.error(t("common.noAiConfigured"), {
        description: t("common.noAiConfiguredDesc"),
      });
      return;
    }

    customController.current?.abort();
    const controller = new AbortController();
    customController.current = controller;
    setIsLoadingCustom(true);
    try {
      const chart = await generateCustomChart(
        settings,
        table,
        columnTypes,
        customPrompt.trim(),
        controller.signal,
      );
      if (controller.signal.aborted) return;
      if (!chart) {
        toast.warning(t("charts.couldNotGenerate"));
      } else {
        update((prev) => ({
          aiSuggestions: [...prev.aiSuggestions, chart],
          customPrompt: "",
        }));
        toast.success(t("charts.chartCreated", { title: chart.title }));
      }
    } catch (err) {
      if (!controller.signal.aborted) toast.error(
        err instanceof Error ? err.message : t("charts.couldNotGenerate"),
      );
    } finally {
      if (customController.current === controller) setIsLoadingCustom(false);
    }
  }, [customPrompt, table, columnTypes, update, t]);

  const handleRemoveSuggestion = useCallback(
    (suggestion: ChartSuggestion) => {
      update((prev) => ({
        aiSuggestions: prev.aiSuggestions.filter((s) => s !== suggestion),
      }));
    },
    [update],
  );

  const handleApplySuggestion = useCallback(
    (s: ChartSuggestion) => {
      update({
        chartType: s.type,
        xCol: s.xColumn,
        yCol: s.yColumn,
        aggregation: s.aggregation,
        activeTab: "manual",
      });
      toast.success(t("charts.applied", { title: s.title }));
    },
    [update, t],
  );

  return (
    <div className="space-y-4 p-4">
      {/* Tab switcher */}
      <div className="flex items-center gap-2">
        <div className="flex rounded-lg border border-border">
          <button
            onClick={() => update({ activeTab: "manual" })}
            className={`px-3 py-1.5 text-sm font-medium transition-colors ${
              activeTab === "manual"
                ? "bg-accent text-foreground"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            {t("charts.manual")}
          </button>
          <button
            onClick={() => update({ activeTab: "ai" })}
            className={`flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium transition-colors ${
              activeTab === "ai"
                ? "bg-accent text-foreground"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            <Sparkles className="h-3.5 w-3.5" />
            {t("charts.aiCharts")}
          </button>
        </div>

        <div className="flex-1" />

        {activeTab === "manual" && (
          <>
            <button
              onClick={() => {
                update({
                  chartType: "bar",
                  xCol: categoryCols[0] ?? table.columns[0] ?? "",
                  yCol: numericCols[0] ?? table.columns[1] ?? "",
                  aggregation: "sum",
                });
              }}
              className="flex items-center gap-1 rounded-lg border border-border px-3 py-1.5 text-sm text-muted-foreground hover:bg-accent hover:text-foreground"
              title={t("charts.resetChartSettings")}
            >
              <RotateCcw className="h-3.5 w-3.5" />
              {t("charts.reset")}
            </button>
            <button
              onClick={handleExportPNG}
              className="flex items-center gap-1 rounded-lg border border-border px-3 py-1.5 text-sm text-muted-foreground hover:bg-accent"
              title={t("charts.exportChartPng")}
              aria-label={t("charts.exportChartPng")}
            >
              <Download className="h-3.5 w-3.5" />
              {t("charts.png")}
            </button>
          </>
        )}
      </div>

      {activeTab === "manual" ? (
        <>
          {/* Manual controls */}
          <div className="flex flex-wrap items-end gap-3">
            <div>
              <label className="mb-1 block text-xs text-muted-foreground">
                {t("charts.chartType")}
              </label>
              <select
                value={chartType}
                onChange={(e) =>
                  update({ chartType: e.target.value as ChartType })
                }
                className="rounded-lg border border-border bg-accent px-3 py-1.5 text-sm text-foreground focus:outline-none"
              >
                <option value="bar">{t("charts.bar")}</option>
                <option value="line">{t("charts.line")}</option>
                <option value="pie">{t("charts.pie")}</option>
                <option value="scatter">{t("charts.scatter")}</option>
                <option value="area">{t("charts.area")}</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs text-muted-foreground">
                {t("charts.xAxis")}
              </label>
              <select
                value={xCol}
                onChange={(e) => update({ xCol: e.target.value })}
                className="rounded-lg border border-border bg-accent px-3 py-1.5 text-sm text-foreground focus:outline-none"
              >
                {table.columns.map((c) => (
                  <option key={c} value={c}>
                    {c}{" "}
                    {columnTypes[c] === "number"
                      ? t("charts.numSuffix")
                      : columnTypes[c] === "date"
                        ? t("charts.dateSuffix")
                        : ""}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs text-muted-foreground">
                {t("charts.yAxis")}
              </label>
              <select
                value={yCol}
                onChange={(e) => update({ yCol: e.target.value })}
                className="rounded-lg border border-border bg-accent px-3 py-1.5 text-sm text-foreground focus:outline-none"
              >
                {table.columns.map((c) => (
                  <option key={c} value={c}>
                    {c}{" "}
                    {columnTypes[c] === "number"
                      ? t("charts.numSuffix")
                      : columnTypes[c] === "date"
                        ? t("charts.dateSuffix")
                        : ""}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs text-muted-foreground">
                {t("charts.aggregation")}
              </label>
              <select
                value={aggregation}
                onChange={(e) =>
                  update({ aggregation: e.target.value as Aggregation })
                }
                className="rounded-lg border border-border bg-accent px-3 py-1.5 text-sm text-foreground focus:outline-none"
              >
                <option value="sum">{t("charts.sum")}</option>
                <option value="avg">{t("charts.average")}</option>
                <option value="count">{t("charts.count")}</option>
                <option value="min">{t("charts.min")}</option>
                <option value="max">{t("charts.max")}</option>
                <option value="none">{t("charts.noneRaw")}</option>
              </select>
            </div>
          </div>

          {/* Manual chart */}
          <div ref={chartContainerRef} className="h-80 w-full">
            <ChartRenderer
              data={manualChartData}
              chartType={chartType}
              theme={theme}
            />
          </div>

          {/* Histograms for numeric columns */}
          {numericCols.length > 0 && (
            <div className="space-y-4 border-t border-border pt-4">
              <h3 className="text-sm font-semibold text-foreground">
                {t("charts.valueDistribution")}
              </h3>
              <div className="grid gap-4 sm:grid-cols-2">
                {numericCols.map((col) => {
                  const values = table.rows
                    .map((r) => r[col])
                    .filter((v): v is number => typeof v === "number");
                  if (values.length === 0) return null;

                  const min = values.reduce((a, b) => Math.min(a, b), Infinity);
                  const max = values.reduce((a, b) => Math.max(a, b), -Infinity);
                  const bucketCount = Math.min(15, Math.max(5, Math.ceil(Math.sqrt(values.length))));
                  const range = max - min || 1;
                  const bucketSize = range / bucketCount;

                  const buckets = Array.from({ length: bucketCount }, (_, i) => ({
                    label: `${Math.round((min + i * bucketSize) * 100) / 100}`,
                    count: 0,
                  }));

                  for (const v of values) {
                    const idx = Math.min(
                      Math.floor((v - min) / bucketSize),
                      bucketCount - 1,
                    );
                    buckets[idx]!.count++;
                  }

                  return (
                    <div key={col} className="rounded-lg border border-border bg-accent/30 p-3">
                      <p className="mb-2 text-xs font-medium text-muted-foreground">
                        {col}
                        <span className="ml-2 text-blue-400">{t("charts.values", { count: values.length })}</span>
                      </p>
                      <div className="h-32">
                        <ResponsiveContainer width="100%" height="100%">
                          <BarChart data={buckets}>
                            <CartesianGrid strokeDasharray="3 3" stroke={theme.grid} />
                            <XAxis dataKey="label" stroke={theme.axis} tick={{ fontSize: 9 }} />
                            <YAxis stroke={theme.axis} tick={{ fontSize: 9 }} />
                            <Tooltip
                              contentStyle={{
                                backgroundColor: theme.tooltipBg,
                                border: `1px solid ${theme.tooltipBorder}`,
                                borderRadius: "8px",
                              }}
                            />
                            <Bar dataKey="count" fill="#6366f1" radius={[2, 2, 0, 0]} />
                          </BarChart>
                        </ResponsiveContainer>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Correlation matrix */}
          {numericCols.length >= 2 && (
            <CorrelationMatrix table={table} numericCols={numericCols} />
          )}

          {/* Date binning */}
          {table.columns.some((c) => columnTypes[c] === "date") && (
            <DateBinning table={table} columnTypes={columnTypes} theme={theme} />
          )}
        </>
      ) : (
        <>
          {/* AI controls */}
          <div className="space-y-3">
            {/* Suggest button */}
            <div className="flex items-center gap-2">
              <button
                onClick={handleSuggestCharts}
                disabled={isLoadingAI}
                className="flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-500 disabled:opacity-50"
              >
                {isLoadingAI ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Sparkles className="h-4 w-4" />
                )}
                {isLoadingAI ? t("charts.analyzingData") : t("charts.suggestCharts")}
              </button>

              {aiSuggestions.length > 0 && (
                <button
                  onClick={() => update({ aiSuggestions: [] })}
                  className="flex items-center gap-1 rounded-lg border border-border px-3 py-2 text-sm text-muted-foreground hover:bg-accent"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  {t("charts.clear")}
                </button>
              )}
            </div>

            {/* Custom chart prompt */}
            <div className="flex gap-2">
              <input
                type="text"
                value={customPrompt}
                onChange={(e) => update({ customPrompt: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing && !isLoadingCustom) handleCustomChart();
                }}
                placeholder={t("charts.describeChart")}
                className="flex-1 rounded-lg border border-border bg-accent px-3 py-2 text-sm text-foreground placeholder-muted-foreground focus:border-indigo-500 focus:outline-none"
                disabled={isLoadingCustom}
              />
              <button
                onClick={handleCustomChart}
                disabled={!customPrompt.trim() || isLoadingCustom}
                className="rounded-lg bg-indigo-600 px-3 py-2 text-white hover:bg-indigo-500 disabled:opacity-50"
                aria-label={t("charts.generateCustom")}
              >
                {isLoadingCustom ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <Send className="h-4 w-4" />
                )}
              </button>
            </div>
          </div>

          {/* AI suggestions grid */}
          {aiSuggestions.length === 0 && !isLoadingAI && (
            <div className="flex flex-col items-center gap-3 py-8 text-center">
              <Sparkles className="h-10 w-10 text-muted-foreground/40" />
              <div>
                <p className="text-sm font-medium text-foreground">
                  {t("charts.aiChartSuggestions")}
                </p>
                <p className="mt-1 max-w-sm text-xs text-muted-foreground">
                  {t("charts.aiChartSuggestionsDesc")}
                </p>
              </div>
            </div>
          )}

          {isLoadingAI && aiSuggestions.length === 0 && (
            <div className="flex flex-col items-center gap-3 py-8">
              <Loader2 className="h-8 w-8 animate-spin text-indigo-400" />
              <p className="text-sm text-muted-foreground">
                {t("charts.analyzingRows", { rows: table.rows.length, cols: table.columns.length })}
              </p>
            </div>
          )}

          {aiSuggestions.length > 0 && (
            <div className="grid gap-4 sm:grid-cols-2">
              {aiSuggestions.map((suggestion) => {
                const data = processChartData(
                  table,
                  suggestion.xColumn,
                  suggestion.yColumn,
                  suggestion.aggregation,
                );
                const Icon = CHART_TYPE_ICONS[suggestion.type];
                return (
                  <div
                    key={suggestionKey(suggestion)}
                    className="group rounded-xl border border-border bg-accent/30 transition-colors hover:border-indigo-500/40"
                  >
                    {/* Card header */}
                    <div className="flex items-start gap-2 border-b border-border/50 px-3 py-2">
                      <div className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-indigo-500/20">
                        <Icon className="h-3.5 w-3.5 text-indigo-400" />
                      </div>
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-semibold text-foreground">
                          {suggestion.title}
                        </p>
                        <p className="truncate text-[11px] text-muted-foreground">
                          {suggestion.description}
                        </p>
                      </div>
                      <div className="flex shrink-0 gap-1 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
                        <button
                          onClick={() => handleApplySuggestion(suggestion)}
                          className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
                          title={t("charts.applyToManual")}
                          aria-label={t("charts.applyToManual")}
                        >
                          <BarChart3 className="h-3.5 w-3.5" />
                        </button>
                        <button
                          onClick={() => handleRemoveSuggestion(suggestion)}
                          className="rounded p-1 text-muted-foreground hover:bg-red-500/20 hover:text-red-400"
                          title={t("charts.removeChart")}
                          aria-label={t("charts.removeChart")}
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>

                    {/* Chart */}
                    <div className="h-48 px-2 py-2">
                      <ChartRenderer
                        data={data}
                        chartType={suggestion.type}
                        theme={theme}
                      />
                    </div>

                    {/* Footer */}
                    <div className="border-t border-border/50 px-3 py-1.5">
                      <p className="text-[10px] text-muted-foreground">
                        {t("charts.xVsY", { x: suggestion.xColumn, y: suggestion.yColumn })} &middot;{" "}
                        {suggestion.aggregation} &middot;{" "}
                        {suggestion.reasoning}
                      </p>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}
    </div>
  );
}

/* ---------- Correlation Matrix ---------- */

function pearsonCorrelation(x: number[], y: number[]): number {
  const n = x.length;
  if (n < 2) return 0;
  const meanX = x.reduce((a, b) => a + b, 0) / n;
  const meanY = y.reduce((a, b) => a + b, 0) / n;
  let num = 0;
  let denX = 0;
  let denY = 0;
  for (let i = 0; i < n; i++) {
    const dx = x[i]! - meanX;
    const dy = y[i]! - meanY;
    num += dx * dy;
    denX += dx * dx;
    denY += dy * dy;
  }
  const den = Math.sqrt(denX * denY);
  return den === 0 ? 0 : num / den;
}

function CorrelationMatrix({
  table,
  numericCols,
}: {
  table: ParsedDumpTable;
  numericCols: string[];
}) {
  const { t } = useTranslation();
  const matrix = useMemo(() => {
    const cols = numericCols.slice(0, 10); // Limit to 10 for readability
    const colValues: Record<string, number[]> = {};
    for (const col of cols) {
      colValues[col] = table.rows
        .map((r) => r[col])
        .map((v) => (typeof v === "number" ? v : NaN));
    }

    return cols.map((rowCol) =>
      cols.map((colCol) => {
        const x = colValues[rowCol]!;
        const y = colValues[colCol]!;
        const pairs = x
          .map((v, i) => [v, y[i]!] as [number, number])
          .filter(([a, b]) => !isNaN(a) && !isNaN(b));
        return pearsonCorrelation(
          pairs.map((p) => p[0]),
          pairs.map((p) => p[1]),
        );
      }),
    );
  }, [table, numericCols]);

  const cols = numericCols.slice(0, 10);

  return (
    <div className="space-y-2 border-t border-border pt-4">
      <h3 className="text-sm font-semibold text-foreground">{t("charts.correlationMatrix")}</h3>
      <div className="overflow-x-auto">
        <table className="text-xs">
          <thead>
            <tr>
              <th className="px-2 py-1" />
              {cols.map((c) => (
                <th key={c} className="max-w-[80px] truncate px-2 py-1 font-medium text-muted-foreground">
                  {c}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {cols.map((rowCol, ri) => (
              <tr key={rowCol}>
                <td className="max-w-[80px] truncate px-2 py-1 font-medium text-muted-foreground">
                  {rowCol}
                </td>
                {cols.map((_, ci) => {
                  const val = matrix[ri]![ci]!;
                  const rounded = Math.round(val * 100) / 100;
                  const absVal = Math.abs(val);
                  const bg =
                    val > 0
                      ? `rgba(34, 197, 94, ${absVal * 0.5})`
                      : val < 0
                        ? `rgba(239, 68, 68, ${absVal * 0.5})`
                        : "transparent";
                  return (
                    <td
                      key={ci}
                      className="px-2 py-1 text-center font-mono"
                      style={{ backgroundColor: bg }}
                      title={`${rowCol} × ${cols[ci]}: ${rounded}`}
                    >
                      {rounded}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/* ---------- Date Binning ---------- */

type DateBin = "day" | "week" | "month" | "year";

/** `2024-03-01`, `2024-03` or `2024`, which JavaScript reads as UTC midnight. */
const DATE_ONLY = /^\d{4}(?:-\d{2}){0,2}$/;
/** Ends with the zone of its time: Z, UTC, GMT, +02, -0500, +05:30, PST. */
const WITH_ZONE = /\d:\d{2}(?::\d{2}(?:\.\d+)?)?\s*(?:[A-Z]{1,4}|[+-]\d{2}(?::?\d{2})?)$/i;
const TWELVE_HOURS = /\s*[AP]M$/i;

// In UTC throughout, so that a chart does not depend on where it is read. A date
// without a zone, which JavaScript takes for a local one, keeps the day it is written with.
export function binDate(dateStr: string, bin: DateBin): string {
  let d = new Date(dateStr);
  if (isNaN(d.getTime())) return dateStr;
  const text = dateStr.trim();
  if (!DATE_ONLY.test(text) && (TWELVE_HOURS.test(text) || !WITH_ZONE.test(text))) {
    d = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  }
  switch (bin) {
    case "day":
      return d.toISOString().slice(0, 10);
    case "week": {
      const day = d.getUTCDay();
      const monday = new Date(d);
      monday.setUTCDate(d.getUTCDate() - day + (day === 0 ? -6 : 1));
      return `W ${monday.toISOString().slice(0, 10)}`;
    }
    case "month":
      return d.toISOString().slice(0, 7);
    case "year":
      return String(d.getUTCFullYear());
  }
}

function DateBinning({
  table,
  columnTypes,
  theme,
}: {
  table: ParsedDumpTable;
  columnTypes: Record<string, string>;
  theme: ReturnType<typeof useThemeColors>;
}) {
  const { t } = useTranslation();
  const dateCols = table.columns.filter((c) => columnTypes[c] === "date");
  const [selectedCol, setSelectedCol] = useState(dateCols[0] ?? "");
  const [bin, setBin] = useState<DateBin>("month");

  const binData = useMemo(() => {
    if (!selectedCol) return [];
    const groups = new Map<string, number>();
    for (const row of table.rows) {
      const val = row[selectedCol];
      if (val === null || val === undefined) continue;
      const key = binDate(String(val), bin);
      groups.set(key, (groups.get(key) ?? 0) + 1);
    }
    return Array.from(groups.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([label, count]) => ({ label, count }));
  }, [table, selectedCol, bin]);

  if (dateCols.length === 0) return null;

  return (
    <div className="space-y-3 border-t border-border pt-4">
      <h3 className="text-sm font-semibold text-foreground">{t("charts.dateDistribution")}</h3>
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <label className="mb-1 block text-xs text-muted-foreground">{t("charts.column")}</label>
          <select
            value={selectedCol}
            onChange={(e) => setSelectedCol(e.target.value)}
            className="rounded-lg border border-border bg-accent px-3 py-1.5 text-sm text-foreground focus:outline-none"
          >
            {dateCols.map((c) => (
              <option key={c} value={c}>{c}</option>
            ))}
          </select>
        </div>
        <div>
          <label className="mb-1 block text-xs text-muted-foreground">{t("charts.groupBy")}</label>
          <select
            value={bin}
            onChange={(e) => setBin(e.target.value as DateBin)}
            className="rounded-lg border border-border bg-accent px-3 py-1.5 text-sm text-foreground focus:outline-none"
          >
            <option value="day">{t("charts.day")}</option>
            <option value="week">{t("charts.week")}</option>
            <option value="month">{t("charts.month")}</option>
            <option value="year">{t("charts.year")}</option>
          </select>
        </div>
      </div>
      {binData.length > 0 && (
        <div className="h-48">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={binData}>
              <CartesianGrid strokeDasharray="3 3" stroke={theme.grid} />
              <XAxis dataKey="label" stroke={theme.axis} tick={{ fontSize: 10 }} />
              <YAxis stroke={theme.axis} tick={{ fontSize: 10 }} />
              <Tooltip
                contentStyle={{
                  backgroundColor: theme.tooltipBg,
                  border: `1px solid ${theme.tooltipBorder}`,
                  borderRadius: "8px",
                }}
              />
              <Bar dataKey="count" fill="#f59e0b" radius={[2, 2, 0, 0]} />
            </BarChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}
