import type { Diagram } from "db-schema-toolkit";
import { createProject, parseProject, type Project } from "@/lib/project/project";
import { workerRequest } from "./worker-request";

/** `onUnread` gets the statements that the project lacks, when there are any: see `warnUnread`. */
export async function parseSchemaInput(content: string, fileName?: string, signal?: AbortSignal, onUnread?: (statements: string[]) => void): Promise<Project> {
  signal?.throwIfAborted();
  // A pasted project file has no name; no schema format starts with an object.
  if (fileName ? fileName.toLowerCase().endsWith(".json") : content.trimStart().startsWith("{")) return parseProject(content);
  const worker = new Worker(new URL("../../workers/schema.worker.ts", import.meta.url));
  const { diagram, unread } = await workerRequest<{ diagram: Diagram; unread: string[] }>(worker, { content, fileName }, signal);
  if (unread.length) onUnread?.(unread);
  return createProject(diagram);
}
