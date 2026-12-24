import { describe, expect, it } from "vitest";
import type { Diagram } from "../../src/domain";
import { parseMikroORMSchema } from "../../src/mikroorm/mikroorm-parser";
import { parseSequelizeSchema } from "../../src/sequelize/sequelize-parser";
import { exportDiagramToSQL } from "../../src/sql-export";
import { parseTypeORMSchema } from "../../src/typeorm/typeorm-parser";

const keysIn = (diagram: Diagram) =>
  exportDiagramToSQL(diagram, "postgresql").split("\n").filter((line) => /PRIMARY KEY \(.*,|FOREIGN KEY/.test(line)).map((line) => line.trim().replace(/[;,]$/, ""));
const columnsOf = (diagram: Diagram, table: string) =>
  diagram.tables.find((t) => t.name === table)!.fields.map((f) => `${f.name} ${f.type}${f.nullable ? "" : " NOT NULL"}${f.unique ? " UNIQUE" : ""}`);
const foreignKey = (table: string, columns: string[], target: string, targetColumns: string[], actions = "") => {
  const list = (names: string[]) => names.map((name) => `"${name}"`).join(", ");
  return `ALTER TABLE "${table}" ADD CONSTRAINT "fk_${table}_${columns.join("_")}" FOREIGN KEY (${list(columns)}) REFERENCES "${target}" (${list(targetColumns)})${actions}`;
};

describe("keys on several columns in TypeORM", () => {
  const line = `
    @Entity("order_lines")
    export class OrderLine {
      @PrimaryColumn({ type: "uuid", name: "order_id" })
      orderId: string;
      @PrimaryColumn({ name: "line_no" })
      lineNo: number;
      @Column()
      label: string;
    }`;

  it("are read from @JoinColumn with a list", () => {
    const diagram = parseTypeORMSchema(`${line}
      @Entity("shipments")
      export class Shipment {
        @PrimaryGeneratedColumn()
        id: number;
        @Column({ name: "order_id", type: "uuid" })
        orderId: string;
        @ManyToOne(() => OrderLine, { onDelete: "CASCADE", nullable: false })
        @JoinColumn([
          { name: "line_no", referencedColumnName: "lineNo" },
          { name: "order_id", referencedColumnName: "orderId" },
        ])
        line: OrderLine;
      }`);
    expect(columnsOf(diagram, "order_lines")).toEqual(["order_id UUID NOT NULL", "line_no INTEGER NOT NULL", "label VARCHAR NOT NULL"]);
    expect(columnsOf(diagram, "shipments")).toEqual(["id INTEGER NOT NULL UNIQUE", "order_id UUID NOT NULL", "line_no INTEGER NOT NULL"]);
    expect(keysIn(diagram)).toEqual([
      `PRIMARY KEY ("order_id", "line_no")`,
      foreignKey("shipments", ["line_no", "order_id"], "order_lines", ["line_no", "order_id"], " ON DELETE CASCADE"),
    ]);
    expect(diagram.relationships.map((r) => r.cardinality)).toEqual(["one-to-many", "one-to-many"]);
  });

  it("make a column for each one of the target when no name is given", () => {
    const diagram = parseTypeORMSchema(`
      @Entity()
      export class Shipment {
        @PrimaryGeneratedColumn()
        id: number;
        @ManyToOne(() => OrderLine)
        line: OrderLine;
      }${line}`);
    expect(columnsOf(diagram, "Shipment")).toEqual(["id INTEGER NOT NULL UNIQUE", "lineOrderId UUID", "lineLineNo INTEGER"]);
    expect(keysIn(diagram)).toContain(foreignKey("Shipment", ["lineOrderId", "lineLineNo"], "order_lines", ["order_id", "line_no"]));
  });

  it("are read from @ForeignKey on the class, for that class only", () => {
    const diagram = parseTypeORMSchema(`${line}
      @ForeignKey(() => OrderLine, ["order", "line"], ["orderId", "lineNo"], { onUpdate: "CASCADE" })
      @Entity("notes")
      export class Note { @PrimaryColumn() id: number; @Column({ name: "order_id" }) order: string; @Column() line: number; }
      @Entity("tags")
      export class Tag { @PrimaryColumn() id: number; }`);
    expect(keysIn(diagram)).toEqual([
      `PRIMARY KEY ("order_id", "line_no")`,
      foreignKey("notes", ["order_id", "line"], "order_lines", ["order_id", "line_no"], " ON UPDATE CASCADE"),
    ]);
  });

  it("can be made of relations, and share a column", () => {
    const diagram = parseTypeORMSchema(`
      @Entity("tenants") export class Tenant { @PrimaryColumn() id: number; }
      @Entity("nodes")
      export class Node {
        @ManyToOne(() => Tenant, { primary: true })
        @JoinColumn({ name: "tenant_id" })
        tenant: Tenant;
        @PrimaryColumn()
        id: number;
        @ManyToOne(() => Node)
        @JoinColumn([{ name: "tenant_id", referencedColumnName: "tenant" }, { name: "parent_id", referencedColumnName: "id" }])
        parent: Node;
      }`);
    expect(columnsOf(diagram, "nodes")).toEqual(["tenant_id INTEGER NOT NULL", "id INTEGER NOT NULL", "parent_id INTEGER"]);
    expect(keysIn(diagram)).toEqual([
      `PRIMARY KEY ("tenant_id", "id")`,
      foreignKey("nodes", ["tenant_id"], "tenants", ["id"]),
      foreignKey("nodes", ["tenant_id", "parent_id"], "nodes", ["tenant_id", "id"]),
    ]);
  });

  it("are whole in a join table", () => {
    const diagram = parseTypeORMSchema(`${line}
      @Entity("tags")
      export class Tag {
        @PrimaryColumn() id: number;
        @ManyToMany(() => OrderLine)
        @JoinTable({ name: "line_tags", inverseJoinColumns: [{ name: "o", referencedColumnName: "orderId" }, { name: "l", referencedColumnName: "lineNo" }] })
        lines: OrderLine[];
      }`);
    expect(keysIn(diagram)).toEqual([
      `PRIMARY KEY ("order_id", "line_no")`,
      `PRIMARY KEY ("tagsId", "o", "l")`,
      foreignKey("line_tags", ["tagsId"], "tags", ["id"]),
      foreignKey("line_tags", ["o", "l"], "order_lines", ["order_id", "line_no"]),
    ]);
  });

  it("do not take the place of a reference to one column", () => {
    const diagram = parseTypeORMSchema(`${line}
      @Entity("notes")
      export class Note {
        @PrimaryColumn() id: number;
        @ManyToOne(() => OrderLine) @JoinColumn({ name: "line", referencedColumnName: "lineNo" }) line: OrderLine;
      }`);
    expect(keysIn(diagram)).toContain(foreignKey("notes", ["line"], "order_lines", ["line_no"]));
  });
});

describe("keys on several columns in MikroORM", () => {
  const entities = `
    @Entity({ tableName: "orders" }) export class Order { @PrimaryKey() id!: number; }
    @Entity({ tableName: "products" }) export class Product { @PrimaryKey({ type: "uuid" }) id!: string; }
    @Entity({ tableName: "order_items" })
    export class OrderItem {
      @ManyToOne({ primary: true })
      order: Order;
      @ManyToOne(() => Product, { primary: true })
      product: Product;
      @Property({ default: 1 })
      amount!: number;
    }`;

  it("are read from the relations that make them", () => {
    const diagram = parseMikroORMSchema(entities);
    expect(columnsOf(diagram, "order_items")).toEqual(["order INTEGER NOT NULL", "product INTEGER NOT NULL", "amount INTEGER NOT NULL"]);
    expect(keysIn(diagram)).toEqual([
      `PRIMARY KEY ("order", "product")`,
      foreignKey("order_items", ["order"], "orders", ["id"]),
      foreignKey("order_items", ["product"], "products", ["id"]),
    ]);
  });

  it("are one foreign key, with the names of joinColumns or without them", () => {
    const diagram = parseMikroORMSchema(`${entities}
      @Entity({ tableName: "shipments" })
      export class Shipment {
        @PrimaryKey() id!: number;
        @ManyToOne({ entity: () => OrderItem, joinColumns: ["order_id", "product_id"], nullable: true, deleteRule: "cascade" })
        item?: OrderItem;
        @ManyToOne(() => OrderItem)
        other!: OrderItem;
      }`);
    expect(columnsOf(diagram, "shipments")).toEqual([
      "id INTEGER NOT NULL UNIQUE", "order_id INTEGER", "product_id INTEGER", "other_order INTEGER NOT NULL", "other_product INTEGER NOT NULL",
    ]);
    expect(keysIn(diagram).slice(-2)).toEqual([
      foreignKey("shipments", ["order_id", "product_id"], "order_items", ["order", "product"], " ON DELETE CASCADE"),
      foreignKey("shipments", ["other_order", "other_product"], "order_items", ["order", "product"]),
    ]);
  });
});

describe("keys on several columns in Sequelize", () => {
  const line = `
    const OrderLine = sequelize.define("order_lines", {
      order_id: { type: DataTypes.UUID, primaryKey: true },
      lineNo: { type: DataTypes.INTEGER, primaryKey: true, field: "line_no" },
    });`;

  it("are read from the references that cover the key of the target", () => {
    const diagram = parseSequelizeSchema(`${line}
      const Shipment = sequelize.define("shipments", {
        id: { type: DataTypes.INTEGER, primaryKey: true },
        line_no: { type: DataTypes.INTEGER, references: { model: OrderLine, key: "line_no" }, onDelete: "CASCADE" },
        order_id: { type: DataTypes.UUID, references: { model: "order_lines", key: "order_id" }, onDelete: "CASCADE" },
      });`);
    expect(columnsOf(diagram, "order_lines")).toEqual(["order_id UUID NOT NULL", "lineNo INTEGER NOT NULL"]);
    expect(keysIn(diagram)).toEqual([
      `PRIMARY KEY ("order_id", "lineNo")`,
      foreignKey("shipments", ["order_id", "line_no"], "order_lines", ["order_id", "lineNo"], " ON DELETE CASCADE"),
    ]);
  });

  it("refer to the column that is stated when it is not the whole key", () => {
    const diagram = parseSequelizeSchema(`${line}
      const Note = sequelize.define("notes", {
        id: { type: DataTypes.INTEGER, primaryKey: true },
        line: { type: DataTypes.INTEGER, references: { model: "order_lines", key: "line_no" } },
      });`);
    expect(keysIn(diagram)).toContain(foreignKey("notes", ["line"], "order_lines", ["lineNo"]));
  });

  it("are read from addConstraint", () => {
    const diagram = parseSequelizeSchema(`${line}
      const Shipment = sequelize.define("shipments", {
        orderId: { type: DataTypes.UUID, field: "order_id" },
        line: DataTypes.INTEGER,
      });
      await queryInterface.addConstraint("shipments", { fields: ["order_id", "line"], type: "primary key" });
      await queryInterface.addConstraint("shipments", {
        fields: ["order_id", "line"],
        type: "foreign key",
        references: { table: "order_lines", fields: ["order_id", "line_no"] },
        onDelete: "cascade",
      });`);
    expect(keysIn(diagram)).toEqual([
      `PRIMARY KEY ("order_id", "lineNo")`,
      `PRIMARY KEY ("orderId", "line")`,
      foreignKey("shipments", ["orderId", "line"], "order_lines", ["order_id", "lineNo"], " ON DELETE CASCADE"),
    ]);
  });
});
