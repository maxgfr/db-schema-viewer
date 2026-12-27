"use client";

import { memo, useEffect, useRef, useState } from "react";
import { type NodeProps } from "@xyflow/react";
import { X } from "lucide-react";
import { useTranslation } from "@/lib/i18n/context";

interface StickyNoteData {
  text: string;
  color: string;
  onTextChange: (id: string, text: string) => void;
  onDelete: (id: string) => void;
  onColorChange?: (id: string, color: string) => void;
}

const NOTE_COLORS = [
  { id: "0", light: "bg-yellow-100 border-yellow-300", dark: "dark:bg-yellow-400/20 dark:border-yellow-500/50", dot: "bg-yellow-400" },
  { id: "1", light: "bg-blue-100 border-blue-300", dark: "dark:bg-blue-400/20 dark:border-blue-500/50", dot: "bg-blue-400" },
  { id: "2", light: "bg-emerald-100 border-emerald-300", dark: "dark:bg-emerald-400/20 dark:border-emerald-500/50", dot: "bg-emerald-400" },
  { id: "3", light: "bg-pink-100 border-pink-300", dark: "dark:bg-pink-400/20 dark:border-pink-500/50", dot: "bg-pink-400" },
  { id: "4", light: "bg-orange-100 border-orange-300", dark: "dark:bg-orange-400/20 dark:border-orange-500/50", dot: "bg-orange-400" },
  { id: "5", light: "bg-purple-100 border-purple-300", dark: "dark:bg-purple-400/20 dark:border-purple-500/50", dot: "bg-purple-400" },
];

function getColorClasses(color: string) {
  const idx = parseInt(color) || 0;
  const c = NOTE_COLORS[idx % NOTE_COLORS.length]!;
  return `${c.light} ${c.dark}`;
}

function StickyNoteNodeComponent({ id, data }: NodeProps) {
  const { t } = useTranslation();
  const { text, color, onTextChange, onDelete, onColorChange } = data as unknown as StickyNoteData;
  const [isEditing, setIsEditing] = useState(false);
  const [showColors, setShowColors] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  /** What was typed and has not come back as `text` yet. A text that is none of it comes from another device. */
  const typed = useRef<string[]>([]);
  useEffect(() => {
    if (!field.current) return;
    const own = field.current.value === text ? typed.current.length : typed.current.indexOf(text) + 1;
    typed.current = typed.current.slice(own);
    if (own || field.current.value === text) return;
    const { selectionStart, selectionEnd } = field.current;
    field.current.value = text;
    field.current.setSelectionRange(selectionStart, selectionEnd);
  }, [text]);
  const edit = () => {
    typed.current = [];
    setIsEditing(true);
  };
  const colorClasses = getColorClasses(color);

  return (
    <div
      className={`group relative min-w-[140px] max-w-[220px] rounded-lg border-2 ${colorClasses} p-3 shadow-lg`}
    >
      {/* Top bar: color dots + delete. A touch screen has no hover: always shown there, and larger. */}
      <div className="absolute -top-2 right-0 left-0 flex items-center justify-center gap-1 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:-top-4 pointer-coarse:opacity-100">
        {showColors && NOTE_COLORS.map((c) => (
          <button
            key={c.id}
            type="button"
            onClick={() => { onColorChange?.(id, c.id); setShowColors(false); }}
            className={`h-4 w-4 pointer-coarse:h-6 pointer-coarse:w-6 rounded-full border border-white/50 shadow-sm ${c.dot} hover:scale-125 transition-transform`}
            title={t("stickyNote.color", { number: Number(c.id) + 1 })}
            aria-label={t("stickyNote.color", { number: Number(c.id) + 1 })}
          />
        ))}
        {!showColors && (
          <button
            type="button"
            onClick={() => setShowColors(true)}
            className={`h-4 w-4 pointer-coarse:h-6 pointer-coarse:w-6 rounded-full border border-white/50 shadow-sm ${NOTE_COLORS[parseInt(color) % NOTE_COLORS.length]?.dot ?? "bg-yellow-400"}`}
            title={t("stickyNote.changeColor")}
            aria-label={t("stickyNote.changeColor")}
          />
        )}
        <button
          type="button"
          onClick={() => onDelete(id)}
          className="ml-1 rounded-full bg-card p-0.5 shadow-sm hover:bg-red-100 dark:hover:bg-red-900/50"
          title={t("stickyNote.delete")}
          aria-label={t("stickyNote.delete")}
        >
          <X className="h-3 w-3 pointer-coarse:h-5 pointer-coarse:w-5 text-muted-foreground" />
        </button>
      </div>

      {isEditing ? (
        <textarea
          ref={field}
          autoFocus
          defaultValue={text}
          onChange={(event) => {
            typed.current.push(event.target.value);
            onTextChange(id, event.target.value);
          }}
          onBlur={() => setIsEditing(false)}
          onKeyDown={(e) => {
            if (e.key === "Escape") e.currentTarget.blur();
          }}
          placeholder={t("stickyNote.placeholder")}
          className="nodrag nowheel w-full resize-none bg-transparent text-xs text-gray-800 placeholder-gray-400 focus:outline-none dark:text-gray-100 dark:placeholder-gray-500"
          rows={3}
        />
      ) : (
        <div
          onDoubleClick={edit}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              edit();
            }
          }}
          role="button"
          tabIndex={0}
          className="cursor-text whitespace-pre-wrap text-xs text-gray-800 dark:text-gray-100"
          title={t("stickyNote.doubleClickToEdit")}
        >
          {text || t("stickyNote.doubleClickToEditFallback")}
        </div>
      )}
    </div>
  );
}

export const StickyNoteNode = memo(StickyNoteNodeComponent);
