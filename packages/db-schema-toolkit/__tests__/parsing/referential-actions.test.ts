import { describe, expect, it } from "vitest";
import { parseSchemaFile, parseSQLWithType, type DatabaseType, type Diagram } from "../../src";
import { exportDiagramToSQL } from "../../src/export";

const reference = (diagram: Diagram, table: string, name: string) =>
  diagram.tables.find((t) => t.name === table)?.fields.find((f) => f.name === name)?.references;

describe("actions of a foreign key", () => {
  const sql = `
    CREATE TABLE users (id INT PRIMARY KEY);
    CREATE TABLE posts (
      id INT PRIMARY KEY,
      author_id INT REFERENCES users(id) ON DELETE CASCADE,
      editor_id INT,
      reader_id INT,
      plain_id INT REFERENCES users(id),
      FOREIGN KEY (editor_id) REFERENCES users(id) ON DELETE SET NULL ON UPDATE NO ACTION
    );
    ALTER TABLE posts ADD CONSTRAINT reader FOREIGN KEY (reader_id) REFERENCES users(id) ON UPDATE RESTRICT;
  `;
  const expected = {
    author_id: { table: "users", field: "id", onDelete: "CASCADE" },
    editor_id: { table: "users", field: "id", onDelete: "SET NULL", onUpdate: "NO ACTION" },
    reader_id: { table: "users", field: "id", onUpdate: "RESTRICT" },
    plain_id: { table: "users", field: "id" },
  };
  // The last two are read by the regex parser
  const types: DatabaseType[] = ["postgresql", "sqlite", "bigquery", "snowflake"];

  it.each(types)("are read from SQL (%s)", (type) => {
    const diagram = parseSQLWithType(sql, type);
    for (const [name, value] of Object.entries(expected)) expect(reference(diagram, "posts", name)).toEqual(value);
  });

  it("are the same after an export and an import", () => {
    const again = parseSQLWithType(exportDiagramToSQL(parseSQLWithType(sql, "postgresql")), "postgresql");
    for (const [name, value] of Object.entries(expected)) expect(reference(again, "posts", name)).toEqual(value);
  });

  it.each([
    ["schema.prisma", `model User {\n  id Int @id\n  posts Post[]\n}\nmodel Post {\n  id Int @id\n  authorId Int?\n  author User? @relation(fields: [authorId], references: [id], onDelete: SetNull, onUpdate: Cascade)\n}`, "Post", "authorId"],
    ["schema.dbml", `Table users {\n  id int [pk]\n}\nTable posts {\n  id int [pk]\n  author_id int\n}\nRef: posts.author_id > users.id [delete: set null, update: cascade]`, "posts", "author_id"],
    ["schema.ts", `import { pgTable, integer } from "drizzle-orm/pg-core";\nexport const users = pgTable("users", { id: integer("id").primaryKey() });\nexport const posts = pgTable("posts", { id: integer("id").primaryKey(), author_id: integer("author_id").references(() => users.id, { onDelete: "set null", onUpdate: "cascade" }) });`, "posts", "author_id"],
    ["typeorm.ts", `@Entity("users")\nexport class User {\n  @PrimaryGeneratedColumn()\n  id: number;\n}\n@Entity("posts")\nexport class Post {\n  @PrimaryGeneratedColumn()\n  id: number;\n  @ManyToOne(() => User, (user) => user.posts, { onDelete: "SET NULL", onUpdate: "CASCADE" })\n  @JoinColumn({ name: "author_id" })\n  author: User;\n}`, "posts", "author_id"],
    ["mikroorm.ts", `@Entity({ tableName: "users" })\nexport class User {\n  @PrimaryKey()\n  id!: number;\n  @Property()\n  name!: string;\n}\n@Entity({ tableName: "posts" })\nexport class Post {\n  @PrimaryKey()\n  id!: number;\n  @Property()\n  title!: string;\n  @ManyToOne(() => User, { deleteRule: "set null", updateRule: "cascade" })\n  author!: User;\n}`, "posts", "author"],
    ["sequelize.ts", `const User = sequelize.define("users", { id: { type: DataTypes.INTEGER, primaryKey: true } });\nconst Post = sequelize.define("posts", { id: { type: DataTypes.INTEGER, primaryKey: true }, author_id: { type: DataTypes.INTEGER, references: { model: "users", key: "id" }, onDelete: "SET NULL", onUpdate: "CASCADE" } });`, "posts", "author_id"],
    ["association.ts", `const User = sequelize.define("users", { id: { type: DataTypes.INTEGER, primaryKey: true } });\nconst Post = sequelize.define("posts", { id: { type: DataTypes.INTEGER, primaryKey: true } });\nUser.hasMany(Post, { foreignKey: "author_id", onDelete: "SET NULL", onUpdate: "CASCADE" });`, "posts", "author_id"],
  ])("are read from %s", (fileName, content, table, field) => {
    const found = reference(parseSchemaFile(content, fileName), table, field);
    expect(found).toMatchObject({ onDelete: "SET NULL", onUpdate: "CASCADE" });
  });
});
