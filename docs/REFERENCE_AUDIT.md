# Reference Repository Audit (`mongo-to-postgres` v0.0.5)

- **Source**: https://github.com/alxnkt/mongo-to-postgres (v0.0.5, MIT License, `Copyright (c) 2020 alxnkt`)
- **Archived Reference**: [`reference/mongo-to-postgres-v0.0.5/`](../reference/mongo-to-postgres-v0.0.5/)

This audit separates **directly observed defects** (verified by reading the upstream source) from **runtime/behavioral hypotheses** (requiring live MongoDB/PostgreSQL integration tests to confirm exact failure modes).

---

## 1. Directly Observed Issues in Upstream Code

### 1.1 `index.js` — Connection, Error Handling & Process Lifecycle
- **Invalid logger method**: Lines 19 and 32 call `console.err(err)` instead of `console.error(err)`. In Node.js, `console.err` is `undefined`, throwing a `TypeError` when a connection error occurs.
- **Continues after connection failure**: The `try/catch` blocks around `mongoose.connect(...)` (lines 11–20) and `Knex(...)` (lines 24–33) catch errors and proceed to invoke `performProcess(mongooseConn, knex, collections)` with `undefined` or unverified connections.
- **Unawaited async work & premature `process.exit(0)`**: Line 35 calls `performProcess(...)` without `await` or `return`, so the exported `async` function resolves immediately. Line 38 chains `.finally(() => process.exit(0))`, forcing exit code `0` even when `performProcess` rejects, and preventing callers from handling errors or reusing the function as a library.
- **No client cleanup**: Neither `mongooseConn.disconnect()` / `mongoose.disconnect()` nor `knex.destroy()` is called before exiting.
- **Legacy Mongoose options**: Line 14 passes `{ useNewUrlParser: true, useUnifiedTopology: true }` despite `package.json` declaring `"mongoose": "^8.9.5"`. Mongoose 6+ removed/deprecated these options and Mongoose 8 rejects or warns on unsupported legacy options.
- **Lazy Knex initialization**: `Knex({ client: 'pg', connection: ... })` (lines 25–28) constructs a pool lazily without executing a readiness query (e.g., `SELECT 1`), so invalid PostgreSQL credentials or unreachable hosts are not detected at connection time.

### 1.2 `settings.js` & `README.md` — Credentials & Configuration
- **Hardcoded dummy credentials**: `settings.js` line 3 contains `'postgres://postgres:secret@localhost:5432/dbname'`. Replaced with `.env.example` templates in DataBridge.
- **README sample configuration defects**:
  - `README.md` line 63 defines `links: { awards: ['emplyees__awards', 'employee_id', 'award_id'] }` (table name typo `emplyees__awards`), while omitting `awards` from `foreignKeys` (lines 59–61). In `src/put-to-postgres.js` line 70, `links` looks up `foreignKeys[fieldName]`, which is `undefined`, causing `collections.find(...)` to return `undefined` and `.idsMap` access on line 83 to throw `TypeError`.
  - Requires manual dependency ordering of `collections` and pre-created empty PostgreSQL tables.

### 1.3 `src/get-from-mongo.js` — Extraction & Memory
- **Unbounded RAM load**: `await Model.find({})` (line 13) loads the entire collection into memory at once with no cursor, `batchSize`, projection, or checkpoint/resume.
- **Internal Mongoose property access**: Lines 15–16 mutate `r._doc.__v` and return `r._doc` directly instead of `.lean()` or native MongoDB driver cursors.
- **Empty schema**: `new mongoose.Schema({}, { collection: collectionName })` lacks strict/explicit field typing, and calling `mongooseConn.model(collectionName, ...)` repeatedly in the same process throws `OverwriteModelError` if a collection is processed twice.

### 1.4 `src/put-to-postgres.js` — Transformation, FK Resolution & Loading
- **Input mutation**: Lines 19–21, 28, 40–42, and 49 mutate `currentRow` in place (renaming, redefining, overwriting FKs, and `delete currentRow._id`).
- **Silent array stripping & BSON loss**: Lines 52–57 run `JSON.parse(JSON.stringify(currentRow))` and delete every array property. This alters BSON types (`Date` becomes ISO string, `Decimal128`/`ObjectId` lose type fidelity) and silently discards array fields not declared in `links`.
- **Linear $O(n)$ FK lookup & row-by-row inserts**: Lines 38–39 and 83 use `maps.find(x => x.oldId === ...)` inside a per-row loop, resulting in $O(n \cdot m)$ lookup complexity, and lines 59–61 / 86 execute one `await knex(...).insert(...)` per row with no batching or transaction.
- **Silent NULL on missing FK**: Lines 40–42 silently set `currentRow[fieldName] = null` when `mapedField` is not found, masking referential integrity failures.
- **Brittle `ObjectID` check**: Line 74 checks `relatedField.constructor.name === 'ObjectID'`. Modern `bson` / `mongodb` drivers use `ObjectId` (lowercase `d`), or values may be strings/subclasses, causing the `else` branch to invoke `linksTableAttrs[3]` (`undefined` when omitted, throwing `TypeError`).
- **Version-dependent `.returning('id')` handling**: Line 64 assumes `newId[0]` is a scalar ID (`{ oldId, newId: newId[0] }`). In Knex 2.x with `pg`, `.returning('id')` returns `[{ id: 1 }]` (an array of objects), which causes `newId[0]` to store `{ id: 1 }` instead of `1`.
- **No durability or idempotency**: No transactions, no `ON CONFLICT` upserts, no persistent ID map, no checkpoints, no reconciliation, and no duplicate handling.

### 1.5 `package.json` & `.eslintrc` — Tooling & Dependencies
- **Unused dependency**: `package.json` declares `"bookshelf": "^1.2.0"`, which is never imported anywhere in `index.js`, `settings.js`, or `src/`.
- **ESLint parser mismatch**: `.eslintrc` line 2 specifies `"parser": "babel-eslint"`, whereas `package.json` installs `"@babel/eslint-parser": "^7.18.9"`. Running `eslint` fails unless aligned.
- **Outdated runtime targets**: `README.md` specifies Node.js 13+, MongoDB 4+, PostgreSQL 12+.

---

## 2. Hypotheses Requiring Integration Verification

1. **Knex 2.3.0 + PostgreSQL `.returning('id')` shape**: Expected to return `[{ id: <number> }]`, causing subsequent FK inserts or `idsMap` lookups to fail or insert `[object Object]` / fail parameter binding. (Verified via unit/integration test in DataBridge.)
2. **Mongoose 8.9.5 legacy options**: Passing `useNewUrlParser`/`useUnifiedTopology` to `mongoose.connect()` in Mongoose 8.x is expected to throw `MongoParseError` or emit driver errors.
3. **README `awards` link failure**: Running the exact `README.md` configuration with embedded or ObjectId `awards` is expected to throw `TypeError` on `linksTableAttrs[3]` (due to `'ObjectId'` vs `'ObjectID'`) or `TypeError` on `foreignCollection.idsMap` (due to missing `awards` in `foreignKeys`).
