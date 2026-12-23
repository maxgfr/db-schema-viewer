"use client";

import { memo, useState } from "react";
import { Handle, Position, type NodeProps } from "@xyflow/react";
import { KeyRound, Link, ChevronDown, ChevronUp } from "lucide-react";
import type { DBTable, DBRelationship } from "db-schema-toolkit";
import { useTranslation } from "@/lib/i18n/context";

interface TableNodeData {
  table: DBTable;
  isSelected: boolean;
  relationships: DBRelationship[];
}

const MAX_VISIBLE_FIELDS = 12;

function TableNodeComponent({ data }: NodeProps) {
  const { t } = useTranslation();
  const { table, isSelected } = data as unknown as TableNodeData;
  const [expanded, setExpanded] = useState(false);
  const needsExpand = table.fields.length > MAX_VISIBLE_FIELDS;
  const visibleFields = expanded
    ? table.fields
    : table.fields.slice(0, MAX_VISIBLE_FIELDS);
  const hiddenFields = expanded
    ? []
    : table.fields.slice(MAX_VISIBLE_FIELDS);

  return (
    <div
      className={`min-w-[240px] max-w-[320px] rounded-lg border bg-card shadow-xl transition-all duration-200 ${
        isSelected
          ? "border-indigo-500 shadow-[0_0_20px_rgba(99,102,241,0.3)] ring-1 ring-indigo-500/40"
          : "border-border shadow-black/20"
      }`}
    >
      {/* Header */}
      <div
        className="flex items-center gap-2 rounded-t-lg px-3 py-2"
        style={{ backgroundColor: table.color ?? "#6366f1" }}
      >
        <span className="text-sm font-bold text-white">{table.name}</span>
        {table.isView && (
          <span className="rounded bg-white/20 px-1.5 py-0.5 text-[10px] font-medium text-white">
            {t("tableNode.view")}
          </span>
        )}
      </div>

      {/* Fields — handles rendered inline (not in sub-component) for React Flow v12 compatibility */}
      <div className="divide-y divide-border/50">
        {visibleFields.map((field) => (
          <div key={field.id} className="group relative flex items-center gap-2 px-3 py-1.5">
            <Handle
              type="target"
              position={Position.Left}
              id={`${field.id}-left`}
              className="!h-2 !w-2 !border-slate-500 !bg-slate-700"
              style={{ top: "50%" }}
            />
            <div className="flex w-5 items-center justify-center">
              {field.primaryKey ? (
                <KeyRound className="h-3.5 w-3.5 text-amber-400" />
              ) : field.isForeignKey ? (
                <Link className="h-3.5 w-3.5 text-blue-400" />
              ) : null}
            </div>
            <span
              className={`flex-1 truncate text-xs ${
                field.primaryKey
                  ? "font-semibold text-amber-500 dark:text-amber-200"
                  : field.isForeignKey
                    ? "text-blue-500 dark:text-blue-200"
                    : "text-foreground/80"
              }`}
            >
              {field.name}
            </span>
            <span title={field.type} className="max-w-1/2 truncate font-mono text-[10px] text-muted-foreground">
              {field.type}
            </span>
            {!field.nullable && (
              <span className="text-[10px] font-medium text-rose-400">!</span>
            )}
            <Handle
              type="source"
              position={Position.Right}
              id={`${field.id}-right`}
              className="!h-2 !w-2 !border-slate-500 !bg-slate-700"
              style={{ top: "50%" }}
            />
          </div>
        ))}
      </div>

      {/* Hidden handles for collapsed fields — 1px size so React Flow can measure positions */}
      {hiddenFields.length > 0 && (
        <div className="relative overflow-hidden" style={{ height: 0 }}>
          {hiddenFields.map((field) => (
            <div key={field.id} className="relative">
              <Handle type="target" position={Position.Left} id={`${field.id}-left`} className="!h-px !w-px !border-0 !bg-transparent !opacity-0" />
              <Handle type="source" position={Position.Right} id={`${field.id}-right`} className="!h-px !w-px !border-0 !bg-transparent !opacity-0" />
            </div>
          ))}
        </div>
      )}

      {/* Expand toggle */}
      {needsExpand && (
        <button
          onClick={(e) => {
            e.stopPropagation();
            setExpanded(!expanded);
          }}
          className="flex w-full items-center justify-center gap-1 rounded-b-lg border-t border-border/50 py-1.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          {expanded ? (
            <>
              <ChevronUp className="h-3 w-3" /> {t("tableNode.showLess")}
            </>
          ) : (
            <>
              <ChevronDown className="h-3 w-3" /> {t("tableNode.more", { count: table.fields.length - MAX_VISIBLE_FIELDS })}
            </>
          )}
        </button>
      )}
    </div>
  );
}

export const TableNode = memo(TableNodeComponent);
