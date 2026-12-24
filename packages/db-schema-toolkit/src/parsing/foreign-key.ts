import { generateId } from "../utils";
import type { ParsedRelationship } from "./types";

type ForeignKey = Omit<ParsedRelationship, "sourceColumn" | "targetColumn" | "foreignKey"> & {
  sourceColumns: string[];
  targetColumns: string[];
};

/** A foreign key as one relationship for each pair of columns, tied together when there are several. */
export function foreignKeyPairs({ sourceColumns, targetColumns, ...rest }: ForeignKey): ParsedRelationship[] {
  const pairs = sourceColumns.flatMap((sourceColumn, i) => {
    const targetColumn = targetColumns[i];
    return targetColumn === undefined ? [] : [{ ...rest, sourceColumn, targetColumn }];
  });
  if (pairs.length < 2) return pairs;
  const foreignKey = generateId();
  return pairs.map((pair) => ({ ...pair, foreignKey }));
}
