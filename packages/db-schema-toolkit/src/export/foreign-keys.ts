import type { DBField, DBRelationship, DBTable, Diagram } from "../domain";
import { statedActions } from "./column-utils";

/** The pairs of columns of one foreign key. */
export interface ForeignKeyPairs {
  relationship: DBRelationship;
  sourceTable: DBTable;
  sourceFields: DBField[];
  targetTable: DBTable;
  targetFields: DBField[];
  /** On several columns: it is one constraint, and not one for each of them. */
  composite: boolean;
  actions: ReturnType<typeof statedActions>;
}

/** The relationships of a diagram, with the pairs of columns of one foreign key together. */
export function foreignKeysOf(diagram: Pick<Diagram, "tables" | "relationships">): ForeignKeyPairs[] {
  const tables = new Map(diagram.tables.map((table) => [table.id, table]));
  const groups = new Map<string, ForeignKeyPairs>();
  const keys: ForeignKeyPairs[] = [];

  for (const relationship of diagram.relationships) {
    const sourceTable = tables.get(relationship.sourceTableId);
    const targetTable = tables.get(relationship.targetTableId);
    const sourceField = sourceTable?.fields.find((f) => f.id === relationship.sourceFieldId);
    const targetField = targetTable?.fields.find((f) => f.id === relationship.targetFieldId);
    if (!sourceTable || !targetTable || !sourceField || !targetField) continue;

    const { foreignKey } = relationship;
    const group = foreignKey && groups.get(foreignKey.id);
    if (group) {
      group.sourceFields.push(sourceField);
      group.targetFields.push(targetField);
      group.composite = true;
      group.actions = statedActions({ references: foreignKey });
      continue;
    }
    const key = { relationship, sourceTable, sourceFields: [sourceField], targetTable, targetFields: [targetField], composite: false, actions: statedActions(sourceField) };
    if (foreignKey) groups.set(foreignKey.id, key);
    keys.push(key);
  }
  return keys;
}
