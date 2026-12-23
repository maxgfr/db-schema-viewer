"use client";

import { useState, useCallback, useRef, useMemo, useEffect } from "react";
import { createPortal } from "react-dom";
import { toast } from "sonner";
import { useTranslation } from "@/lib/i18n/context";
import {
	X,
	Upload,
	Table,
	BarChart3,
	Download,
	Search,
	ChevronUp,
	ChevronDown,
	FlaskConical,
	RefreshCw,
	Database,
	Hash,
	Type,
	Calendar,
	ToggleLeft,
	FileQuestion,
	Trash2,
	MessageSquare,
} from "lucide-react";
import type { ParsedDumpTable } from "db-schema-toolkit/data";
import { loadData } from "@/lib/parsing/parse-data";
import { downloadBlob } from "@/lib/export/image-export";
import { INCOMPLETE_DUMP, inferColumnTypes, type InferredType } from "db-schema-toolkit/data";
import type { Diagram } from "db-schema-toolkit";
import { DataCharts } from "./DataCharts";
import { DataChat } from "./DataChat";
import {
	DataExplorerProvider,
	useDataExplorer,
	DEFAULT_VIEW_STATE,
} from "./DataExplorerContext";

interface DataExplorerProps {
	onClose: () => void;
	diagram?: Diagram;
	visible?: boolean;
}

const PAGE_SIZE = 50;
const MAX_FILE_SIZE = 5 * 1024 * 1024; // 5MB

const TYPE_ICON: Record<InferredType, typeof Hash> = {
	number: Hash,
	string: Type,
	date: Calendar,
	boolean: ToggleLeft,
	null: FileQuestion,
};

const TYPE_COLOR: Record<InferredType, string> = {
	number: "text-blue-400",
	string: "text-emerald-400",
	date: "text-amber-400",
	boolean: "text-purple-400",
	null: "text-muted-foreground/50",
};

export function DataExplorer(props: DataExplorerProps) {
	return (
		<DataExplorerProvider>
			<DataExplorerContent {...props} />
		</DataExplorerProvider>
	);
}

function DataExplorerContent({
	onClose,
	diagram,
	visible = true,
}: DataExplorerProps) {
	const { t } = useTranslation();
	const {
		tables,
		setTables,
		selectedTable,
		setSelectedTable,
		dataSource,
		setDataSource,
		setFakeSeed,
    fakeSeed,
		tableViewStates,
		updateTableViewState,
		chatHistory,
		updateChatMessages,
		clearAll,
	} = useDataExplorer();

	const [isDragOver, setIsDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const dataController = useRef<AbortController | null>(null);
  const [isLoadingData, setIsLoadingData] = useState(false);
  useEffect(() => () => dataController.current?.abort(), []);

  // Move focus into the dialog while it is shown and give it back to the opener afterwards.
  useEffect(() => {
    if (!visible) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialogRef.current?.focus();
    return () => {
      if (opener?.isConnected) opener.focus();
    };
  }, [visible]);

	// Per-table view state
	const currentTableKey = selectedTable ?? "";
	const viewState = tableViewStates[currentTableKey] ?? DEFAULT_VIEW_STATE;
	const { view, page, searchQuery, sortColumn, sortDirection } = viewState;

	const setView = useCallback(
		(v: "table" | "chart" | "chat") => {
			updateTableViewState(currentTableKey, { view: v });
		},
		[currentTableKey, updateTableViewState],
	);

  const handleFile = useCallback(async (file: File) => {
    if (file.size > MAX_FILE_SIZE) { toast.error(t("data.fileTooLarge"), { description: t("data.fileTooLargeDesc") }); return; }
    dataController.current?.abort();
    const controller = new AbortController();
    dataController.current = controller;
    setIsLoadingData(true);
    try {
      const content = await file.text();
      controller.signal.throwIfAborted();
      const parsed = await loadData({ kind: "dump", content }, controller.signal);
      if (!parsed.length) { toast.error(t("data.noInsertStatements")); return; }
      clearAll();
      setTables(parsed);
      setSelectedTable(parsed[0]!.name);
      setDataSource("upload");
      toast.success(t("data.loadedTablesWithData", { count: parsed.length }));
    } catch (error) {
      if (controller.signal.aborted) return;
      const message = error instanceof Error ? error.message : t("data.failedToParseDump");
      toast.error(message === INCOMPLETE_DUMP ? t("data.incompleteDump") : message);
    } finally { if (dataController.current === controller) setIsLoadingData(false); }
  }, [setTables, setSelectedTable, setDataSource, clearAll, t]);

  const handleGenerateFakeData = useCallback(async () => {
    if (!diagram?.tables.length) { toast.error(t("data.noSchemaLoaded")); return; }
    dataController.current?.abort();
    const controller = new AbortController();
    dataController.current = controller;
    setIsLoadingData(true);
    const nextSeed = fakeSeed + 1;
    try {
      const faked = await loadData({ kind: "generate", diagram, seed: nextSeed }, controller.signal);
      if (!faked.length) { toast.error(t("data.couldNotGenerate")); return; }
      clearAll();
      setFakeSeed(nextSeed);
      setTables(faked);
      setSelectedTable(faked[0]!.name);
      setDataSource("fake");
      toast.success(t("data.generatedFakeData", { count: faked.length, rows: faked[0]!.rows.length }));
    } catch (error) {
      if (!controller.signal.aborted) toast.error(error instanceof Error ? error.message : t("data.couldNotGenerate"));
    } finally { if (dataController.current === controller) setIsLoadingData(false); }
  }, [diagram, fakeSeed, setFakeSeed, setTables, setSelectedTable, setDataSource, clearAll, t]);

  const handleClearData = useCallback(() => {
    dataController.current?.abort();
    setIsLoadingData(false);
    clearAll();
  }, [clearAll]);

	const handleDragOver = useCallback((e: React.DragEvent) => {
		e.preventDefault();
		setIsDragOver(true);
	}, []);

	const handleDragLeave = useCallback(() => {
		setIsDragOver(false);
	}, []);

	const handleDrop = useCallback(
		(e: React.DragEvent) => {
			e.preventDefault();
			setIsDragOver(false);
			const file = e.dataTransfer.files[0];
			if (file) handleFile(file);
		},
		[handleFile],
	);

	const handleColumnSort = useCallback(
		(col: string) => {
			updateTableViewState(currentTableKey, (prev) => {
				if (prev.sortColumn !== col) {
					return { sortColumn: col, sortDirection: "asc" as const, page: 0 };
				}
				if (prev.sortDirection === "asc") {
					return { sortColumn: col, sortDirection: "desc" as const, page: 0 };
				}
				return { sortColumn: null, sortDirection: null, page: 0 };
			});
		},
		[currentTableKey, updateTableViewState],
	);

	const isAllTables = selectedTable === "__all__";
	const currentTable = isAllTables
		? null
		: tables.find((t) => t.name === selectedTable);

	const columnTypes = useMemo(() => {
		if (!currentTable) return {};
		return inferColumnTypes(currentTable.columns, currentTable.rows);
	}, [currentTable]);

	const stats = useMemo(() => {
		if (!currentTable) return null;
		const numericCols = currentTable.columns.filter(
			(c) => columnTypes[c] === "number",
		);
		const textCols = currentTable.columns.filter(
			(c) => columnTypes[c] === "string",
		);
		const dateCols = currentTable.columns.filter(
			(c) => columnTypes[c] === "date",
		);
		const boolCols = currentTable.columns.filter(
			(c) => columnTypes[c] === "boolean",
		);
		const nullCount = currentTable.rows.reduce((acc, row) => {
			return acc + currentTable.columns.filter((c) => row[c] === null).length;
		}, 0);
		return {
			rows: currentTable.rows.length,
			columns: currentTable.columns.length,
			numericCount: numericCols.length,
			textCount: textCols.length,
			dateCount: dateCols.length,
			boolCount: boolCols.length,
			nullCount,
		};
	}, [currentTable, columnTypes]);

	const columnStats = useMemo(() => {
		if (!currentTable || currentTable.rows.length === 0) return null;
		const result: Record<
			string,
			{ min: number; max: number; avg: number; median: number; distinct: number }
		> = {};
		for (const col of currentTable.columns) {
			if (columnTypes[col] !== "number") continue;
			const values = currentTable.rows
				.map((r) => r[col])
				.filter((v): v is number => typeof v === "number");
			if (values.length === 0) continue;
			const sorted = [...values].sort((a, b) => a - b);
			const sum = sorted.reduce((a, b) => a + b, 0);
			const mid = Math.floor(sorted.length / 2);
			const median =
				sorted.length % 2 === 0
					? (sorted[mid - 1]! + sorted[mid]!) / 2
					: sorted[mid]!;
			result[col] = {
				min: sorted[0]!,
				max: sorted[sorted.length - 1]!,
				avg: Math.round((sum / sorted.length) * 100) / 100,
				median: Math.round(median * 100) / 100,
				distinct: new Set(values).size,
			};
		}
		return Object.keys(result).length > 0 ? result : null;
	}, [currentTable, columnTypes]);

	const filteredRows = useMemo(() => {
		if (!currentTable) return [];
		let rows = currentTable.rows;

		if (searchQuery.trim()) {
			const query = searchQuery.toLowerCase();
			rows = rows.filter((row) =>
				currentTable.columns.some((col) => {
					const val = row[col];
					return val !== null && String(val).toLowerCase().includes(query);
				}),
			);
		}

		if (sortColumn && sortDirection) {
			const col = sortColumn;
			const dir = sortDirection;
			rows = [...rows].sort((a, b) => {
				const aVal = a[col];
				const bVal = b[col];
				if (aVal === null && bVal === null) return 0;
				if (aVal === null) return 1;
				if (bVal === null) return -1;
				if (typeof aVal === "number" && typeof bVal === "number") {
					return dir === "asc" ? aVal - bVal : bVal - aVal;
				}
				const aStr = String(aVal);
				const bStr = String(bVal);
				return dir === "asc"
					? aStr.localeCompare(bStr)
					: bStr.localeCompare(aStr);
			});
		}

		return rows;
	}, [currentTable, searchQuery, sortColumn, sortDirection]);

	const totalPages = Math.ceil(filteredRows.length / PAGE_SIZE);
	const safePage = Math.min(page, Math.max(0, totalPages - 1));
	const pageRows = filteredRows.slice(safePage * PAGE_SIZE, (safePage + 1) * PAGE_SIZE);

	const handleExportCSV = useCallback(() => {
		if (!currentTable) return;
		const escapeCSV = (value: string) => {
			// Text that a spreadsheet would run as a formula gets an apostrophe; numbers do not.
			const str = /^[=+\-@\t\r]/.test(value) && !Number.isFinite(Number(value)) ? `'${value}` : value;
			if (str.includes(",") || str.includes('"') || str.includes("\n") || str.includes("\r")) {
				return `"${str.replace(/"/g, '""')}"`;
			}
			return str;
		};
		const header = currentTable.columns.map(escapeCSV).join(",");
		const rows = filteredRows.map((row) =>
			currentTable.columns
				.map((col) => {
					const val = row[col];
					if (val === null || val === undefined) return "";
					return escapeCSV(String(val));
				})
				.join(","),
		);
		const csv = [header, ...rows].join("\n");
		// Excel reads UTF-8 only after a byte order mark.
		downloadBlob(`\ufeff${csv}`, `${currentTable.name}.csv`, "text/csv;charset=utf-8");
		toast.success(t("data.csvExported"));
	}, [currentTable, filteredRows, t]);

	const allTablesStats = useMemo(() => {
		if (tables.length === 0) return null;
		const totalRows = tables.reduce((sum, t) => sum + t.rows.length, 0);
		const totalCols = tables.reduce((sum, t) => sum + t.columns.length, 0);
		return { totalRows, totalCols, tableCount: tables.length };
	}, [tables]);

	// Synthetic table for "All tables" chart view
	const overviewTable = useMemo((): ParsedDumpTable | null => {
		if (tables.length === 0) return null;
		return {
			name: "All Tables Overview",
			columns: ["table_name", "row_count", "column_count"],
			rows: tables.map((t) => ({
				table_name: t.name,
				row_count: t.rows.length,
				column_count: t.columns.length,
			})),
		};
	}, [tables]);

	// Chat
	const chatKey = selectedTable ?? "__default__";
	const currentChatMessages = chatHistory[chatKey] ?? [];
	const handleChatMessagesChange = useCallback(
		(
			update:
				| import("./DataExplorerContext").DataChatMessage[]
				| ((
						prev: import("./DataExplorerContext").DataChatMessage[],
				  ) => import("./DataExplorerContext").DataChatMessage[]),
		) => {
			updateChatMessages(chatKey, update);
		},
		[chatKey, updateChatMessages],
	);

	const chartTable = isAllTables ? overviewTable : currentTable;
	const chatTables = isAllTables ? tables : currentTable ? [currentTable] : [];

	const hasDiagram = diagram && diagram.tables.length > 0;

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
					aria-labelledby="data-explorer-title"
					tabIndex={-1}
					className="animate-scale-in pointer-events-auto flex max-h-[95vh] min-h-[95vh] w-full max-w-[90vw] flex-col rounded-2xl border border-border bg-card shadow-2xl focus:outline-none"
					onClick={(e) => e.stopPropagation()}
				>
					{isLoadingData && <p role="status" className="px-6 py-2 text-sm text-muted-foreground">{t("project.importing")}</p>}
      {/* Header */}
					<div className="flex items-center justify-between border-b border-border px-6 py-4">
						<div className="flex items-center gap-3">
							<h2 id="data-explorer-title" className="text-lg font-bold text-foreground">
								{t("data.title")}
							</h2>
							{dataSource !== "none" && (
								<span
									className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium ${
										dataSource === "fake"
											? "bg-purple-500/15 text-purple-400"
											: "bg-blue-500/15 text-blue-400"
									}`}
								>
									{dataSource === "fake" ? (
										<>
											<FlaskConical className="h-3 w-3" /> {t("data.generatedData")}
										</>
									) : (
										<>
											<Database className="h-3 w-3" /> {t("data.sqlDump")}
										</>
									)}
								</span>
							)}
						</div>
            <button className="ml-auto rounded-md px-3 py-2 text-sm hover:bg-accent" onClick={() => fileInputRef.current?.click()}>{t("data.uploadDump")}</button>
						<button
							type="button"
							onClick={onClose}
							className="rounded-lg p-2 hover:bg-accent"
							aria-label={t("data.close")}
							title={t("data.close")}
						>
							<X className="h-5 w-5 text-muted-foreground" />
						</button>
					</div>


									<input
										ref={fileInputRef}
										type="file"
										accept=".sql,.txt"
										className="hidden"
										onChange={(e) => {
											const file = e.target.files?.[0];
											// Reset so choosing the same file again still fires a change event.
											e.target.value = "";
											if (file) handleFile(file);
										}}
									/>
          {tables.length === 0 ? (
						/* ── Empty state ── */
						<div className="flex flex-col items-center overflow-y-auto p-4 sm:p-12">
							<h3 className="mb-2 text-xl font-bold text-foreground">
								{t("data.exploreYourData")}
							</h3>
							<p className="mb-8 max-w-md text-center text-sm text-muted-foreground">
								{t("data.exploreDesc")}
							</p>

							<div className="flex w-full max-w-2xl flex-col gap-6 sm:flex-row">
								{/* Upload card */}
								<div
									className={`flex flex-1 flex-col items-center rounded-xl border-2 border-dashed p-6 transition-colors ${
										isDragOver
											? "border-indigo-500 bg-indigo-500/10"
											: "border-border hover:border-border/80"
									}`}
									onDragOver={handleDragOver}
									onDragLeave={handleDragLeave}
									onDrop={handleDrop}
								>
									<Upload className="mb-3 h-8 w-8 text-muted-foreground" />
									<p className="mb-1 text-sm font-semibold text-foreground">
										{isDragOver ? t("data.dropFileHere") : t("data.uploadDump")}
									</p>
									<p className="mb-4 text-center text-xs text-muted-foreground">
										{t("data.dragDropBrowse")}
									</p>
									<button
										onClick={() => fileInputRef.current?.click()}
										className="rounded-lg bg-indigo-600 px-5 py-2 text-sm font-semibold text-white hover:bg-indigo-500"
									>
									{t("data.chooseFile")}
									</button>
									<p className="mt-3 text-xs text-muted-foreground/60">
										{t("data.max5mb")}
									</p>
								</div>

								{/* Generate card */}
								{hasDiagram && (
									<div className="flex flex-1 flex-col items-center rounded-xl border border-border bg-accent/30 p-6">
										<FlaskConical className="mb-3 h-8 w-8 text-purple-400" />
										<p className="mb-1 text-sm font-semibold text-foreground">
											{t("data.generateTestData")}
										</p>
										<p className="mb-4 text-center text-xs text-muted-foreground">
											{t("data.generateTestDataDesc", { count: diagram!.tables.length })}
										</p>
										<button
											onClick={handleGenerateFakeData}
                  disabled={isLoadingData}
											className="rounded-lg bg-purple-600 px-5 py-2 text-sm font-semibold text-white hover:bg-purple-500"
										>
											{t("data.generateData")}
										</button>
										<p className="mt-3 text-xs text-muted-foreground/60">
											{t("data.rowsPerTable")}
										</p>
									</div>
								)}
							</div>

							<p className="mt-6 max-w-md text-center text-xs text-muted-foreground/60">
								{t("data.browserProcessed")}
							</p>
						</div>
					) : (
						<div
							className="relative flex flex-1 overflow-hidden"
							onDragOver={handleDragOver}
							onDragLeave={handleDragLeave}
							onDrop={handleDrop}
						>
							{isDragOver && (
								<div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center rounded-2xl border-2 border-dashed border-indigo-500 bg-indigo-500/10">
									<p className="text-sm font-semibold text-indigo-400">
										{t("data.dropReplaceData")}
									</p>
								</div>
							)}
							{/* ── Left sidebar: table list ── */}
							<div className="flex w-28 shrink-0 flex-col border-r border-border sm:w-52">
								{/* Sidebar header */}
								<div className="flex items-center justify-between border-b border-border px-3 py-2">
									<span className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
										{t("data.tables", { count: tables.length })}
									</span>
									<div className="flex items-center gap-1">
										{hasDiagram && dataSource === "fake" && (
											<button
												type="button"
												onClick={handleGenerateFakeData}
                  disabled={isLoadingData}
												className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground"
												title={t("data.regenerateData")}
												aria-label={t("data.regenerateData")}
											>
												<RefreshCw className="h-3.5 w-3.5" />
											</button>
										)}
										<button
											type="button"
											onClick={handleClearData}
											className="rounded p-1 text-muted-foreground hover:bg-accent hover:text-red-400"
											title={t("data.clearData")}
											aria-label={t("data.clearData")}
										>
											<Trash2 className="h-3.5 w-3.5" />
										</button>
									</div>
								</div>

								{/* Table list */}
								<nav className="flex-1 overflow-y-auto py-1">
									{tables.length > 1 && (
										<button
											type="button"
											onClick={() => setSelectedTable("__all__")}
											className={`flex w-full items-center gap-2 px-3 py-2 text-left text-sm transition-colors ${
												isAllTables
													? "border-r-2 border-indigo-500 bg-indigo-500/10 text-foreground"
													: "text-muted-foreground hover:bg-accent hover:text-foreground"
											}`}
										>
											<Database className="h-3.5 w-3.5 shrink-0" />
											<span className="truncate font-medium">{t("data.allTables")}</span>
											<span className="ml-auto shrink-0 rounded-full bg-accent px-1.5 py-0.5 text-[10px] font-mono tabular-nums text-muted-foreground">
												{tables.reduce((s, t) => s + t.rows.length, 0)}
											</span>
										</button>
									)}
									{tables.map((tbl) => (
										<button
											type="button"
											key={tbl.name}
											onClick={() => setSelectedTable(tbl.name)}
											className={`flex w-full items-center gap-2 px-3 py-2 text-left text-sm transition-colors ${
												selectedTable === tbl.name
													? "border-r-2 border-indigo-500 bg-indigo-500/10 text-foreground"
													: "text-muted-foreground hover:bg-accent hover:text-foreground"
											}`}
											title={t("data.tableTooltip", { name: tbl.name, rows: tbl.rows.length, cols: tbl.columns.length })}
										>
											<Table className="h-3.5 w-3.5 shrink-0" />
											<span className="truncate">{tbl.name}</span>
											<span className="ml-auto shrink-0 rounded-full bg-accent px-1.5 py-0.5 text-[10px] font-mono tabular-nums text-muted-foreground">
												{tbl.rows.length}
											</span>
										</button>
									))}
								</nav>
							</div>

							{/* ── Right content ── */}
							<div className="flex flex-1 flex-col overflow-hidden">
								{/* Toolbar: view toggle + actions */}
								<div className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2">
									{/* View toggle */}
									<div className="flex rounded-lg border border-border">
										<button
											type="button"
											onClick={() => setView("table")}
											className={`flex items-center gap-1 rounded-l-lg px-3 py-1.5 text-sm transition-colors ${
												view === "table"
													? "bg-accent text-foreground"
													: "text-muted-foreground hover:text-foreground"
											}`}
										>
											<Table className="h-3.5 w-3.5" /> {t("data.viewTable")}
										</button>
										<button
											type="button"
											onClick={() => setView("chart")}
											className={`flex items-center gap-1 px-3 py-1.5 text-sm transition-colors ${
												view === "chart"
													? "bg-accent text-foreground"
													: "text-muted-foreground hover:text-foreground"
											}`}
										>
											<BarChart3 className="h-3.5 w-3.5" /> {t("data.viewCharts")}
										</button>
										<button
											type="button"
											onClick={() => setView("chat")}
											className={`flex items-center gap-1 rounded-r-lg px-3 py-1.5 text-sm transition-colors ${
												view === "chat"
													? "bg-accent text-foreground"
													: "text-muted-foreground hover:text-foreground"
											}`}
										>
											<MessageSquare className="h-3.5 w-3.5" /> {t("data.viewChat")}
										</button>
									</div>

									<div className="flex-1" />

									{/* Stats inline */}
									{!isAllTables && stats && (
										<div className="flex items-center gap-2 text-xs text-muted-foreground">
											<span>{t("data.rows", { count: stats.rows })}</span>
											<span className="text-border">&middot;</span>
											<span className="flex items-center gap-1">
												{t("data.colsCount", { count: stats.columns })}
												{stats.numericCount > 0 && (
													<span className="inline-flex items-center gap-0.5 text-blue-400">
														<Hash className="h-2.5 w-2.5" />
														{stats.numericCount}
													</span>
												)}
												{stats.textCount > 0 && (
													<span className="inline-flex items-center gap-0.5 text-emerald-400">
														<Type className="h-2.5 w-2.5" />
														{stats.textCount}
													</span>
												)}
											</span>
											{searchQuery.trim() && (
												<>
													<span className="text-border">&middot;</span>
													<span className="text-indigo-400">
														{t("data.matching", { count: filteredRows.length })}
													</span>
												</>
											)}
										</div>
									)}
									{isAllTables && allTablesStats && (
										<span className="text-xs text-muted-foreground">
											{t("data.totalRows", { count: allTablesStats.totalRows })} &middot;{" "}
											{t("data.columns", { count: allTablesStats.totalCols })}
										</span>
									)}

									<div className="mx-1 h-6 w-px bg-border" />

									<button
										type="button"
										onClick={handleExportCSV}
										className="flex items-center gap-1 rounded-lg border border-border px-3 py-1.5 text-sm text-muted-foreground hover:bg-accent"
										title={t("data.exportCsvTitle")}
									>
										<Download className="h-3.5 w-3.5" />
										{t("data.csv")}
									</button>
								</div>

								{/* Search bar */}
								{view === "table" && currentTable && !isAllTables && (
									<div className="border-b border-border px-4 py-2">
										<div className="relative">
											<Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
											<input
												type="text"
												value={searchQuery}
												onChange={(e) => {
													updateTableViewState(currentTableKey, {
														searchQuery: e.target.value,
														page: 0,
													});
												}}
												placeholder={t("data.searchColumns")}
												className="w-full rounded-lg border border-border bg-accent py-1.5 pl-8 pr-3 text-sm text-foreground placeholder-muted-foreground focus:border-indigo-500 focus:outline-none"
											/>
										</div>
									</div>
								)}

								{/* Content area */}
								<div className="flex-1 overflow-auto">
									{/* Table view */}
									<div
										style={{
											display: view === "table" ? undefined : "none",
										}}
									>
										{isAllTables ? (
											<div className="overflow-x-auto">
												<table className="w-full text-sm">
													<thead className="sticky top-0 z-10">
														<tr className="border-b border-border bg-accent/80 backdrop-blur-sm">
															<th className="whitespace-nowrap px-4 py-2 text-left font-medium text-foreground">
																{t("data.tableHeader")}
															</th>
															<th className="whitespace-nowrap px-4 py-2 text-right font-medium text-foreground">
																{t("data.rowsHeader")}
															</th>
															<th className="whitespace-nowrap px-4 py-2 text-right font-medium text-foreground">
																{t("data.columnsHeader")}
															</th>
															<th className="whitespace-nowrap px-4 py-2 text-left font-medium text-foreground">
																{t("data.columnNames")}
															</th>
														</tr>
													</thead>
													<tbody>
														{tables.map((t) => (
															<tr
																key={t.name}
																onClick={() => setSelectedTable(t.name)}
																className="cursor-pointer border-b border-border/30 transition-colors hover:bg-accent/30"
															>
																<td className="whitespace-nowrap px-4 py-2 font-medium text-foreground">
																	<button
																		type="button"
																		onClick={(e) => { e.stopPropagation(); setSelectedTable(t.name); }}
																		className="rounded text-left hover:underline focus-visible:outline-2 focus-visible:outline-indigo-500"
																	>
																		{t.name}
																	</button>
																</td>
																<td className="whitespace-nowrap px-4 py-2 text-right font-mono text-blue-400/80">
																	{t.rows.length}
																</td>
																<td className="whitespace-nowrap px-4 py-2 text-right font-mono text-muted-foreground">
																	{t.columns.length}
																</td>
																<td
																	className="max-w-[400px] truncate px-4 py-2 text-xs text-muted-foreground"
																	title={t.columns.join(", ")}
																>
																	{t.columns.join(", ")}
																</td>
															</tr>
														))}
													</tbody>
												</table>
											</div>
										) : currentTable ? (
											<div className="overflow-x-auto">
												<table className="w-full text-sm">
													<thead className="sticky top-0 z-10">
														<tr className="border-b border-border bg-accent/80 backdrop-blur-sm">
															{currentTable.columns.map((col) => {
																const colType = columnTypes[col] ?? "string";
																const Icon = TYPE_ICON[colType];
																const sortState =
																	sortColumn === col && sortDirection === "asc"
																		? "ascending"
																		: sortColumn === col && sortDirection === "desc"
																			? "descending"
																			: undefined;
																return (
																	<th
																		key={col}
																		scope="col"
																		aria-sort={sortState}
																		className="select-none whitespace-nowrap p-0 text-left font-medium text-foreground"
																	>
																		<button
																			type="button"
																			onClick={() => handleColumnSort(col)}
																			className="inline-flex w-full items-center gap-1.5 px-4 py-2 text-left font-medium hover:bg-accent focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-indigo-500"
																		>
																			<Icon
																				className={`h-3 w-3 ${TYPE_COLOR[colType]}`}
																			/>
																			{col}
																			{sortColumn === col &&
																				sortDirection === "asc" && (
																					<ChevronUp className="h-3 w-3 text-indigo-400" />
																				)}
																			{sortColumn === col &&
																				sortDirection === "desc" && (
																					<ChevronDown className="h-3 w-3 text-indigo-400" />
																				)}
																		</button>
																	</th>
																);
															})}
														</tr>
													</thead>
													<tbody>
														{pageRows.map((row, i) => (
															<tr
																key={i}
																className="border-b border-border/30 transition-colors hover:bg-accent/30"
															>
																{currentTable.columns.map((col) => {
																	const val = row[col];
																	const colType = columnTypes[col] ?? "string";
																	return (
																		<td
																			key={col}
																			className={`max-w-[240px] truncate whitespace-nowrap px-4 py-1.5 ${
																				val === null
																					? "text-muted-foreground/30 italic"
																					: colType === "number"
																						? "font-mono text-blue-400/80"
																						: colType === "boolean"
																							? "text-purple-400/80"
																							: colType === "date"
																								? "font-mono text-amber-400/70"
																								: "text-muted-foreground"
																			}`}
																			title={
																				val !== null ? String(val) : "NULL"
																			}
																		>
																			{val === null
																				? "NULL"
																				: typeof val === "boolean"
																					? val
																						? "true"
																						: "false"
																					: String(val)}
																		</td>
																	);
																})}
															</tr>
														))}
														{pageRows.length === 0 && (
															<tr>
																<td
																	colSpan={currentTable.columns.length}
																	className="px-4 py-8 text-center text-sm text-muted-foreground"
																>
																	{searchQuery.trim()
																		? t("data.noRowsMatch")
																		: t("data.noDataAvailable")}
																</td>
															</tr>
														)}
													</tbody>
													{columnStats && (
														<tfoot className="border-t-2 border-border bg-accent/50">
															{(["min", "max", "avg", "median", "distinct"] as const).map(
																(stat) => (
																	<tr
																		key={stat}
																		className="border-b border-border/30"
																	>
																		{currentTable.columns.map((col, ci) => (
																			<td
																				key={col}
																				className="whitespace-nowrap px-4 py-1 text-xs font-mono"
																			>
																				{ci === 0 && !columnStats[col] ? (
																					<span className="font-sans font-medium uppercase text-muted-foreground">
																						{t(`data.stat.${stat}`)}
																					</span>
																				) : columnStats[col] ? (
																					<span className="text-blue-400/80">
																						{ci === 0 && (
																							<span className="mr-2 font-sans font-medium uppercase text-muted-foreground">
																								{t(`data.stat.${stat}`)}
																							</span>
																						)}
																						{columnStats[col][stat]}
																					</span>
																				) : null}
																			</td>
																		))}
																	</tr>
																),
															)}
														</tfoot>
													)}
												</table>
											</div>
										) : null}
									</div>

									{/* Chart view - always rendered to persist config */}
									<div
										style={{
											display: view === "chart" ? undefined : "none",
										}}
									>
										{chartTable && <DataCharts table={chartTable} />}
									</div>

									{/* Chat view - always rendered, per-table history */}
									<div
										style={{
											display: view === "chat" ? undefined : "none",
										}}
										className="h-full"
									>
										{chatTables.length > 0 && (
											<DataChat
												tables={chatTables}
												messages={currentChatMessages}
												onMessagesChange={handleChatMessagesChange}
												chatKey={chatKey}
											/>
										)}
									</div>
								</div>

								{/* Pagination */}
								{view === "table" && !isAllTables && totalPages > 1 && (
									<div className="flex items-center justify-between border-t border-border px-4 py-2">
										<button
											type="button"
											onClick={() =>
												updateTableViewState(currentTableKey, (prev) => ({
													page: Math.max(0, Math.min(prev.page, totalPages - 1) - 1),
												}))
											}
											disabled={safePage === 0}
											className="rounded px-3 py-1 text-sm text-muted-foreground hover:bg-accent disabled:opacity-50"
										>
											{t("common.previous")}
										</button>
										<span className="text-xs text-muted-foreground">
											{t("data.pageOf", { current: safePage + 1, total: totalPages })}
										</span>
										<button
											type="button"
											onClick={() =>
												updateTableViewState(currentTableKey, (prev) => ({
													page: Math.min(totalPages - 1, prev.page + 1),
												}))
											}
											disabled={safePage >= totalPages - 1}
											className="rounded px-3 py-1 text-sm text-muted-foreground hover:bg-accent disabled:opacity-50"
										>
											{t("common.next")}
										</button>
									</div>
								)}
							</div>
						</div>
					)}
				</div>
			</div>
		</>
	);

	if (!visible) return null;

	return createPortal(modalContent, document.body);
}
