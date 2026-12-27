# DB Schema Viewer

[![CI](https://github.com/maxgfr/db-schema-viewer/actions/workflows/ci.yml/badge.svg)](https://github.com/maxgfr/db-schema-viewer/actions/workflows/ci.yml)
[![Deploy](https://github.com/maxgfr/db-schema-viewer/actions/workflows/deploy.yml/badge.svg)](https://github.com/maxgfr/db-schema-viewer/actions/workflows/deploy.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Tests](https://img.shields.io/badge/tests-automated-brightgreen)](https://github.com/maxgfr/db-schema-viewer/actions)

> **100% client-side** database schema visualizer. Upload SQL, Drizzle, Prisma, TypeORM, Sequelize, MikroORM, Kysely, or DBML schemas, visualize interactive ER diagrams, analyze with AI, and export to 10 formats. Parsing and visualization stay in your browser; optional AI requests send the relevant schema or data context directly to your chosen provider.

[![Demo: a PostgreSQL file becomes a diagram of its tables and links, a question in plain English returns the SQL query, and the result is exported](docs/demo.webp)](https://db-schema-viewer.maxgfr.fr/)

**[Live Demo](https://db-schema-viewer.maxgfr.fr/)**

---

## Philosophy

- **Local parsing and visualization** — no application backend or account. AI features send what they need of the schema straight to the provider you configure. API keys encrypted (XChaCha20-Poly1305 via pqbox) in the browser, projects in IndexedDB. Saved projects are copied elsewhere only if you [set up a storage of your own](#your-own-storage), encrypted first.
- **Simple UI** — upload a schema, see a diagram. Primary keys, foreign keys, relations (1:1, 1:N, N:M) visible at a glance.
- **Schema analysis, not schema editing** — the tool is a *viewer* and *analyzer*, not a full database designer.
- **Multi-format input** — SQL (9 dialects), Drizzle ORM, Prisma, TypeORM, Sequelize, MikroORM, Kysely, DBML.

---

## Features

### Schema Visualization
- Interactive drag/zoom/pan canvas (React Flow) with table nodes and relationship edges
- **3 ERD notations**: Crow's Foot, UML, and Chen — toggle with one click
- Color-coded tables with PK (amber), FK (blue) icons per field
- Expandable table nodes (12+ fields collapse with "show more")
- MiniMap + Controls for navigation
- **Double-click to zoom** on any table from the sidebar
- **Table grouping** by schema (public, auth, etc.) in the sidebar
- **Expand/collapse all** tables in the sidebar
- **Enhanced stats**: FK count, index count, field count per table
- **Canvas annotations**: add draggable sticky notes on the canvas (4 colors)

### Schema Input

| Format | Status | Parser | Supported Variants |
|--------|--------|--------|--------------------|
| SQL | **Stable** | `node-sql-parser` + regex fallback | PostgreSQL, MySQL, MariaDB, SQLite, Supabase, CockroachDB, ClickHouse, BigQuery, Snowflake |
| Drizzle ORM (.ts) | **Beta** | Regex-based | pgTable, mysqlTable, sqliteTable, pgTableCreator |
| Prisma (.prisma) | **Beta** | Regex-based | All providers (postgresql, mysql, sqlite, cockroachdb) |
| TypeORM (.ts) | **Beta** | Regex-based | @Entity, @Column, @ManyToOne, @OneToMany, @OneToOne |
| DBML (.dbml) | **Beta** | Regex-based | Table, Ref, indexes, inline refs |
| Sequelize (.ts/.js) | **Beta** | Regex-based | sequelize.define(), Model.init(), DataTypes, associations |
| MikroORM (.ts) | **Beta** | Regex-based | @Entity, @Property, @PrimaryKey, @ManyToOne, @OneToOne |
| Kysely (.ts) | **Beta** | Regex-based | interface Database, Generated<T>, ColumnType<S,I,U> |
| Paste SQL | **Stable** | Same as file upload | All dialects |

### Auto-Detection
Weighted pattern matching detects the database type from SQL syntax:
- PostgreSQL: `SERIAL`, `JSONB`, `UUID`, `::`
- MySQL: `AUTO_INCREMENT`, `ENGINE=InnoDB`, backticks
- SQLite: `AUTOINCREMENT`, `PRAGMA`, `WITHOUT ROWID`
- MariaDB: `ENGINE=Aria`, `SYSTEM VERSIONING`
- Supabase: `auth.users`, `storage.buckets`, `pgsodium`
- CockroachDB: `INTERLEAVE IN PARENT`, `crdb_internal`
- ClickHouse: `MergeTree`, `UInt64`, `LowCardinality`
- BigQuery: `INT64`, `STRING`, `STRUCT<`, `ARRAY<`
- Snowflake: `VARIANT`, `NUMBER(38,0)`, `CREATE STAGE`

### Your own storage

Off by default: nothing of it is loaded until you open its panel on the home page, and nothing asked of the network until you set it up there. The projects are then encrypted in the browser with [localkeep](https://github.com/maxgfr/localkeep), kept on a storage of yours (GitHub, GitLab, Codeberg, S3, WebDAV, or a folder, synced by Google Drive or iCloud for example), and shared by the devices set up with the same code. For a folder, each device also chooses it.

- **Kept**: each project, with its tables, relationships, layout and notes.
- **Not kept**: the source code it was imported from, which can hold the address and the password of a database; the view (zoom, filters, notation, colors); the AI settings, key, conversations and scores; the rows of a dump.
- Tables and notes changed on two devices are merged one by one. A note on which both wrote a text becomes two. When both rearranged the same tables, one layout shows and the other version can be put back from the panel; if notes were written too, all the notes are kept, and the tables that both moved stay where the device that merges has them.
- A project deleted on another device while it is open stays on screen, and is saved again if you edit it or ask to keep it.
- A disconnected device keeps its projects. What is deleted there meanwhile is deleted on the storage and the other devices too once it connects to the same storage again.

### Schema Analysis (client-side, no AI)
- **Anti-pattern detection**: tables without PK, nullable FK, orphan tables, naming inconsistencies, reserved words, type mismatches, wide tables, missing FK indexes
- **Normalization validation**: detect potential 1NF violations (multi-value columns, JSON/array types), 2NF issues (composite keys with partial dependencies), and 3NF hints (transitive dependencies)
- **Quality score** (0-100): naming conventions, normalization, relationships, indexing
- **Schema metrics**: table count, field count, relationship count, relational density, FK hierarchy depth, connected components
- **Schema diff**: upload a second schema to compare — added/removed/modified tables, fields, indexes, checks, and relationships

### AI-Powered Analysis
- **Chat mode** — Ask questions about your schema with streaming responses and conversation history
- **Quick actions** — Explain as PM, Suggest indexes, Generate migration, Generate query, Find issues, Test queries
- **Challenge mode** — Structured review with score (0-100), severity levels, and 8 categories
- **Challenge history** — Track score evolution over time with trend indicators
- **Schema diff AI** — Upload two schemas, then let AI evaluate the migration safety and breaking changes
- **Report export** — Download challenge results as JSON or Markdown
- **Review by category** — Filter issues by severity (critical/warning/info) and category (naming, security, performance...)
- **Multi-provider** — OpenAI, Anthropic, Google Gemini, Mistral, or any OpenAI-compatible endpoint
- **Secure** — API keys never leave the browser except to the chosen provider. The key is never stored in clear text: it is encrypted with XChaCha20-Poly1305 via [pqbox](https://github.com/maxgfr/pqbox), under a random 256-bit key kept in IndexedDB. With "Remember the key on this device", the ciphertext is kept in IndexedDB; unchecked (the default), in sessionStorage, so it survives a reload and is unreadable once the tab closes. The encryption key sits in the same browser storage, so whatever can read this browser profile, or run script on this origin (at its old address, shared with the other project pages of maxgfr.github.io), can still decrypt it; the Content-Security-Policy, which restricts scripts, objects, base URIs and form targets, is the defence against injected script. A custom endpoint must use https, or plain http on this machine (Ollama, LM Studio). Other AI settings live in localStorage

### Export

| Format | Details |
|--------|---------|
| **PNG** | 2x scale by default, transparent background option |
| **SVG** | Vector format, lossless |
| **PDF** | Multi-page: title + TOC + diagram + per-table detail (fields, types, FKs, indexes) |
| **SQL** | Cross-dialect conversion with CASCADE, CREATE INDEX, COMMENT ON, ENUM types, CREATE VIEW |
| **Markdown** | Full documentation with tables, columns, indexes, relationships, and embedded Mermaid ERD |
| **Mermaid** | ERD diagram for GitHub READMEs and Mermaid-compatible renderers |
| **DBML** | Compatible with dbdiagram.io |
| **PlantUML** | Entity-relationship diagram |
| **Prisma** | .prisma schema file with models, relations, and field attributes |
| **Drizzle** | TypeScript Drizzle ORM code with table definitions and column builders |
| **Embed** | Embeddable `<iframe>` snippet with encoded schema URL |

### Sharing
- Compress schema to URL via lz-string (like Excalidraw)
- `#d=<encoded>` hash fragment, no server needed
- Size warning when the complete URL exceeds 100,000 characters
- View, notes and navigation filters travel with the link

### Projects and large schemas

- **Recent projects** on the home page, ordered by last modification, with open/delete actions.
- **Autosave** includes the schema, original source, notes and view. The toolbar shows saving, saved or an error with a retry action. Storage failure keeps the open project in memory.
- **The same project in two tabs** never loses work: a tab that only moved the view takes over the changes of the other one, and a tab with changes of its own goes on as a numbered copy.
- **Project files**: Export → Project file downloads `.dbschema.json`. Import it with Auto-Detect to restore the workspace. Credentials, conversations and dump rows are excluded.
- **Navigation**: search table/field names, filter by namespace, isolate a selected table and its direct neighbours, fit results, or show all. Exports contain the complete schema even when the canvas is filtered.
- **Background imports**: schema parsing, dump parsing and fake-data generation run in workers. Closing a schema import cancels it; newer requests supersede older ones.
- Legacy local diagrams and shared links remain readable. Project files have an explicit format/version; unsupported versions are rejected without replacing the open project.

### Data Exploration
- Upload small SQL dumps (INSERT INTO statements, 5MB max) or generate fake data from your schema
- **Drag-and-drop** upload at any time (empty state or with data loaded)
- Paginated table view with NULL highlighting
- **Column sorting** — click a header to sort ASC/DESC, click again to reverse, third click to reset
- **Data search** — filter rows by value across all columns
- **Automatic stats** — min, max, avg, median, distinct count per numeric column in table footer
- **Histograms** — value distribution charts for all numeric columns
- **Correlation matrix** — Pearson correlation heatmap between numeric columns
- **Date binning** — group date columns by day, week, month, or year
- 5 chart types: Bar, Line, Pie, Scatter, Area with aggregation (sum, avg, count, min, max)
- **AI charts** — let AI suggest the best visualizations, or describe a chart in natural language
- **CSV export** — download displayed data (respects current search/sort)
- **Data chat** — ask questions about your data with AI, per-table conversation history

### Theme
- Dark / Light mode toggle with system preference detection
- Flash-free via inline script (no FOUC)
- All components use CSS variable theming

### PWA
- Installable as a desktop/mobile app
- Service worker for offline access to the application shell
- Immutable assets are served from cache; other visited resources use the network with an offline fallback

### i18n
- English, French, German, Italian, Spanish, Chinese, Japanese and Russian
- Language toggle in the editor toolbar (Globe icon)
- English until another language is picked; the choice is kept in localStorage
- 400+ translation keys covering all UI surfaces

---

See [the verification report](docs/quality/validation.md) for coverage, reproducible measurements and remaining limitations.

## Cryptography

Every cryptographic operation of the app goes through [pqbox](https://github.com/maxgfr/pqbox)
(npm `pqbox`), following its
[integration guide](https://github.com/maxgfr/pqbox/blob/main/docs/INTEGRATION.md):

- **The stored AI key** (`src/lib/storage/secret-store.ts`): XChaCha20-Poly1305 under a random
  256-bit key from pqbox, kept in IndexedDB. Format version 2: `0x02 ‖ pqbox ciphertext`, with
  the additional data `ctx("db-schema-viewer/v2/ai-key", where)`, `where` being the store the
  ciphertext is kept in; any other version is refused. pqbox's WebAssembly loads only when the AI
  settings are used; the CSP allows `'wasm-unsafe-eval'` for it (JavaScript `eval` stays blocked).

What stays outside pqbox:

- **TLS** to the AI providers and the model catalog: the browser's.
- **Provider authentication**: API keys sent as each provider's API requires.
- Not cryptographic: share links are compressed with lz-string, not encrypted (whoever has a link
  can read the diagram); table and field ids come from `crypto.randomUUID()`.

## Tech Stack

| Category | Technology |
|----------|-----------|
| Framework | Next.js 16 + React 19 (App Router, static export) |
| Canvas | @xyflow/react 12 |
| SQL Parsing | node-sql-parser 5 + custom regex parsers |
| AI | Vercel AI SDK (ai + @ai-sdk/{openai, anthropic, google, mistral}) |
| Validation | Zod 4 |
| UI | Tailwind CSS 4 + Radix UI + Lucide icons |
| Charts | Recharts 3 |
| Sharing | lz-string |
| Export | html-to-image + jsPDF |
| Testing | Vitest + happy-dom + Playwright |
| CI/CD | GitHub Actions → GitHub Pages, npm, GHCR (Docker) |
| Package Manager | pnpm 10 |

---

## CLI & npm Package

The schema engine is also available as a standalone CLI and Node.js library: **[db-schema-toolkit](https://www.npmjs.com/package/db-schema-toolkit)**

### Install

```bash
# Run directly
npx db-schema-toolkit help

# Install globally
npm install -g db-schema-toolkit

# Homebrew
brew install maxgfr/tap/db-schema-toolkit
```

### Commands

| Command | Description |
|---------|-------------|
| `export <file> -f <fmt>` | Convert schema to sql, markdown, mermaid, prisma, drizzle, dbml, plantuml, or json |
| `analyze <file>` | Quality score (0–100), metrics, anti-patterns. `--fail-under <score>` for CI gates |
| `diff <file1> <file2>` | Compare two schemas — added/removed/modified tables, fields, indexes |
| `parse <file>` | Output full Diagram as JSON |
| `info <file>` | Quick summary: tables, fields, types, constraints |
| `generate <file>` | Generate fake data from a schema as JSON (`--rows <n>`, `--seed <n>`) |
| `share <file>` | Generate a shareable URL that opens in the web viewer |
| `version` | Show version |
| `help` / `help --llm` | Show help (the `--llm` variant is optimized for AI agents) |

Common options: `--output, -o <path>` writes to a file; `--json` for `analyze`, `diff` and `info`; `--db-type, -d` picks the SQL dialect for `export -f sql`. Use `-` as the file to read from stdin, with `--filename <name>` to hint the format (e.g. `--filename schema.prisma`). `--no-color` (or the `NO_COLOR` env var) disables colors.

### Examples

```bash
# Convert Prisma to Markdown documentation
db-schema-toolkit export schema.prisma -f markdown -o docs.md

# Analyze schema quality
db-schema-toolkit analyze schema.sql

# Compare two versions
db-schema-toolkit diff old.sql new.sql

# Fail CI if the quality score drops below 70
db-schema-toolkit analyze schema.sql --fail-under 70

# Pipe JSON for scripting
db-schema-toolkit parse schema.prisma | jq '.tables[].name'

# Read from stdin
cat schema.prisma | db-schema-toolkit info - --filename schema.prisma --json
```

The library can also be used programmatically with 5 entry points (`db-schema-toolkit`, `db-schema-toolkit/export`, `db-schema-toolkit/analysis`, `db-schema-toolkit/ai`, `db-schema-toolkit/data`). See the [package README](packages/db-schema-toolkit/README.md) for full API documentation.

---

## Getting Started

```bash
git clone https://github.com/maxgfr/db-schema-viewer.git
cd db-schema-viewer
pnpm install
pnpm dev        # http://localhost:3000 (rebuilds the toolkit on change)
```

```bash
pnpm test       # Run tests in watch mode
pnpm test:ci    # Build package and run unit/integration tests
pnpm build && pnpm test:e2e  # Browser journeys on the production export
node scripts/benchmark.mjs  # Engine, graph and URL benchmarks
node scripts/browser-benchmark.mjs  # Browser load/filter and 5 MB dump checks
pnpm lint       # ESLint
pnpm typecheck  # TypeScript
pnpm build:export  # Static build for GitHub Pages
```

---

## Supported Databases

| Database | Parser | Dialect | Detection Patterns |
|----------|--------|---------|--------------------|
| PostgreSQL | node-sql-parser | PostgreSQL | SERIAL, JSONB, UUID, ::, TIMESTAMPTZ |
| MySQL | node-sql-parser | MySQL | AUTO_INCREMENT, ENGINE=InnoDB, UNSIGNED |
| MariaDB | node-sql-parser | MySQL | ENGINE=Aria, SYSTEM VERSIONING |
| SQLite | node-sql-parser | SQLite | AUTOINCREMENT, PRAGMA, WITHOUT ROWID |
| Supabase | node-sql-parser | PostgreSQL | auth.users, storage.buckets |
| CockroachDB | node-sql-parser | PostgreSQL | INTERLEAVE IN PARENT, crdb_internal |
| ClickHouse | node-sql-parser | MySQL (preprocessed) | MergeTree, UInt64, LowCardinality |
| BigQuery | Regex parser | — | INT64, STRING, STRUCT<, ARRAY< |
| Snowflake | Regex parser | — | VARIANT, NUMBER(38,0), CREATE STAGE/PIPE |

### ORM & Schema Loaders

| Format | File | What's Parsed |
|--------|------|---------------|
| **Drizzle** | `.ts` / `.js` | pgTable/mysqlTable/sqliteTable/pgTableCreator, column types, .primaryKey(), .notNull(), .unique(), .references(), .default(), relations(), pgEnum, indexes, composite PK |
| **Prisma** | `.prisma` | model, enum, @id, @unique, @default, @relation, @@id, @@index, @@map, @map, datasource provider |
| **TypeORM** | `.ts` | @Entity, @Column, @PrimaryGeneratedColumn, @ManyToOne, @OneToMany, @OneToOne, @JoinColumn, @Index |
| **DBML** | `.dbml` | Table, columns with [pk/unique/not null/default/ref], Ref blocks, inline refs, indexes, aliases |
| **Sequelize** | `.ts` / `.js` | sequelize.define(), Model.init(), DataTypes mapping, primaryKey, allowNull, unique, defaultValue, references, belongsTo/hasMany/hasOne/belongsToMany |
| **MikroORM** | `.ts` | @Entity, @Property, @PrimaryKey, @Unique, @ManyToOne, @OneToOne, @Enum, @Index, TypeScript type inference |
| **Kysely** | `.ts` | interface Database, Generated<T>, ColumnType<S,I,U>, nullable unions, optional fields, FK by naming convention |

---

## Architecture

The schema engine (parsers, exporters, analysis, AI prompts, dump and fake-data logic) lives in the `db-schema-toolkit` workspace package. The web app imports it and adds the UI, workers, storage and browser-only exports.

```
packages/db-schema-toolkit/src/
├── index.ts, export.ts, analysis.ts, ai.ts, data.ts  # Entry points
├── cli.ts                      # db-schema-toolkit CLI
├── domain/                     # Zod schemas (Diagram, DBTable, DBField, etc.)
├── parsing/                    # Shared: format detection + routing
├── sql/                        # SQL parsing pipeline
│   ├── detect-db-type.ts       # Weighted pattern matching
│   ├── sql-import.ts           # SQL → tables and relationships
│   ├── sample-schemas.ts       # Built-in sample schemas
│   ├── schema-templates.ts     # Extended templates (Social, IoT, LMS, Analytics)
│   └── dialects/               # node-sql-parser + regex parsers
├── drizzle/ prisma/ typeorm/ sequelize/ mikroorm/ kysely/ dbml/  # Regex-based parsers
├── export/                     # Markdown/Mermaid/DBML/PlantUML/Prisma/Drizzle
├── sql-export/                 # Cross-dialect SQL generation (CASCADE, INDEX, COMMENT ON, ENUM, VIEW)
├── analysis/                   # Schema analyzer + diff engine
├── ai/                         # AI service + prompt context builder
├── dump/                       # SQL dump parser + type inference + fake data generator
├── layout/                     # Auto-layout algorithm (BFS + grid)
└── sharing/                    # URL encoding (lz-string)

src/
├── app/
│   ├── layout.tsx              # Root layout + theme script + CSP <meta>
│   ├── page.tsx                # Main page (Landing ↔ Editor)
│   ├── globals.css             # Theme variables (dark + light)
│   └── _components/
│       ├── canvas/             # EditorLayout, SchemaCanvas, TableNode, StickyNoteNode, RelationshipEdge
│       ├── landing/            # Landing page with sample schemas + recent projects
│       ├── schema/             # SchemaUpload modal, SchemaSidebar (grouping, zoom, stats)
│       ├── ai/                 # AIPanel (Chat + Challenge + History)
│       ├── analysis/           # SchemaDiffPanel (with AI comparison)
│       ├── data/               # DataExplorer, DataCharts, DataChat
│       ├── export/             # ExportDialog
│       ├── source/             # SourceViewer (original schema code)
│       └── settings/           # APIKeySettings modal
├── workers/                    # Schema parsing, dump parsing and fake data off the main thread
├── lib/
│   ├── parsing/                # Cancellable worker requests
│   ├── graph/                  # Relationship index + navigation filters
│   ├── project/                # Versioned .dbschema.json project files
│   ├── sync/                   # Projects on a storage of the user (localkeep): records, merge, switch
│   ├── storage/                # AI settings + encrypted key (localStorage / IndexedDB), projects (IndexedDB)
│   ├── security/               # Content-Security-Policy (meta tag in export, header in standalone)
│   ├── export/                 # PNG/SVG/PDF
│   ├── sharing/                # URL fragment with diagram, notes and view settings
│   ├── i18n/                   # 8 locales + context provider
│   └── utils.ts                # cn() class-name helper
├── hooks/
│   ├── use-theme.ts            # Dark/Light toggle + localStorage
│   ├── use-project-session.ts  # Autosave, notes, view settings
│   └── use-keyboard-shortcuts.ts
├── components/ui/              # Radix UI wrappers (Button, Tooltip)
└── __tests__/                  # Component, hook and lib tests
```

The AI model picker builds its catalog in the browser from models.dev and OpenRouter when the settings open ([`llm-models`](https://www.npmjs.com/package/llm-models), loaded on demand through llm-connect's `liveCatalog`): only providers the app can call, deprecated models dropped, only the fields the app uses kept. `public/models.json` is the offline fallback; `pnpm fetch-models` writes it before each build and it is not committed.

### Self-hosting with Docker

The two-stage `Dockerfile` (builder → runner, `node:26-alpine`, non-root user) builds the standalone Next.js server, which also sends the CSP and security headers. Images are published to GHCR on releases.

```bash
docker compose up --build   # http://localhost:3000
```

---

## What This "Fully Local" Approach Enables

The fundamental advantage of a 100% client-side viewer is that it can be used:

1. **In enterprises without data leak concerns** — no schema data is transmitted to a third-party server. The tool can be deployed on an intranet or used offline.

2. **For security audits** — analyze a production schema without exposing it. The AI challenge sends only the structure (table/column names and types), never actual data.

3. **For documentation** — generate multi-page PDFs with the diagram + table/field details to include in technical documentation.

4. **For teaching** — students can visualize and understand relationships (0..1, 1..N, N:M), primary keys, and foreign keys without installing a DBMS.

5. **For code review** — upload a schema.prisma or schema.ts directly from the repo, visualize relationships, then run an AI challenge to detect issues before merging.

6. **For migration** — import a PostgreSQL schema, export it as MySQL to see type differences and detect incompatibilities. Use the AI-powered diff to evaluate migration safety.

---

## Contributing

```bash
pnpm install
pnpm dev          # Start dev server
pnpm test         # Run tests in watch mode
pnpm lint         # Lint
pnpm typecheck    # Type check
```

Before submitting a PR, make sure:
- `pnpm lint` — 0 errors, 0 warnings
- `pnpm typecheck` — no errors
- `pnpm test:ci` — all tests pass
- `pnpm build:export` — build succeeds

---

## License

[MIT](LICENSE)
