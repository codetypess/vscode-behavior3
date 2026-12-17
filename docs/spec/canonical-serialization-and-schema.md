# Canonical Serialization and JSON Schemas

Status: Verifying
Date: 2026-12-17
Scope: canonical JSON formatting / semantic key order / array canonicalization / numeric document version 3 / formal JSON Schemas / package exports

## 1. Context

Current Behavior3 tree serialization (`writeTree` / `serializePersistedTree` / `stringifyJson`) already consolidates persisted tree writes into one pipeline and sorts object keys to reduce diff noise, but it has four gaps that weaken both human readability and cross-tool stability:

1. **Alphabetical A-Z key ordering hurts human readability**:
   - At the tree top level, `custom` comes first and `version` is pushed to the bottom.
   - Inside every node, `children` and `conditions` come before `id`, `name`, `desc`, and `uuid`, forcing readers to scroll past hundreds of child lines just to identify a parent node.
   - Inside `VarDecl`, `desc` comes before `name`.
2. **Locale-dependent and edge-case-fragile JSON output**:
   - `keys()` in `webview/shared/json.ts` uses `a.localeCompare(b)`, whose ordering for mixed-case keys (such as 10-character nanoid `overrides` keys or `custom`/`args` keys) can vary across OS locales.
   - `stringifyJson` writes empty objects/arrays across two lines (`{\n}` / `[\n]`), omits a trailing newline at EOF, does not escape object keys, can emit bare `undefined` inside arrays, and can corrupt scientific-notation numbers when stripping trailing zeroes.
3. **Inconsistent set-array ordering**:
   - `variables.imports` and `variables.locals` are only sorted inside `reduceUpdateTreeMeta`, not uniformly across `writeTree`, condition-item `variables`, or build output.
   - `group` keeps click/input order instead of canonical order, causing noisy Git diffs when groups are toggled in different orders.
4. **No formal external JSON Schema contracts**:
   - Validation exists only as hand-written TypeScript normalizers in `webview/shared/schema.ts`. External generators, CI pipelines, and cross-language runtimes have no versioned JSON Schema files to validate against.

## 2. Goals

1. **Human-readable, deterministic semantic key ordering** for all Behavior3 JSON structures:
   - Tree source files (`PersistedTreeModel` / `TreeData`), built trees, condition files, copied node JSON, Node Inspector raw JSON preview, generated `.b3-workspace`, and generated `.b3-setting`.
   - Known schema keys follow fixed semantic order; dynamic maps (`args`, `custom`, `overrides`, `nodeColors`) and any extension keys follow locale-independent code-point order.
2. **Clean, RFC 8259-compliant canonical formatting & integer document version (`3`)**:
   - 2-space indentation, inline `{}` / `[]` for empty containers, single trailing `\n` on pretty-printed files, proper JSON escaping for keys and strings, safe handling of non-finite numbers and `undefined` in arrays.
   - Preserve the existing top-level tree skeleton (`version`, `name`, `prefix`, `group`, `variables`, `custom`, `root`, `overrides`, plus optional `desc`, `export`).
   - With extension `3.2.0`, upgrade `DOCUMENT_VERSION` from semver string `"2.8.0"` to positive integer `3` (`DOCUMENT_VERSION = 3`) so future format revisions increment as simple integers (`3`, `4`, `5`, ...).
   - Keep full backward compatibility when reading legacy files with missing `version` or semver strings (`"1.x"`, `"2.x"`): they open without error and upgrade to `"version": 3` on save or batch upgrade.
   - Extend forward version protection (`compareDocumentVersion` / `isDocumentVersionNewer` / `file-version-guard`) to both positive integers (`>= 4`) and legacy semver strings (`"999.0.0"`).
3. **Canonical set-array sorting**:
   - Uniformly sort unordered declaration arrays by code-point order during serialization and mutation: `group` (deduplicated), `variables.imports` (deduplicated), `variables.locals` (by `name`, then `desc`), `conditions[].variables`, and `inheritedVariables` (condition files only).
   - Never reorder semantically ordered arrays (`children`, `conditions`, `input`, `output`).
4. **Formal JSON Schema contracts (Draft 2020-12)** shipped in the repo, npm package, and VS Code extension:
   - `schemas/tree.schema.json` (source tree files, canonical `version: 3`, legacy semver strings still accepted)
   - `schemas/built-tree.schema.json` (build output trees, `version: 3`, keeping existing build-script compatibility)
   - `schemas/workspace.schema.json` (`.b3-workspace`)
   - `schemas/node-config.schema.json` (`.b3-setting`)
   - Exported via `package.json` (`files` + `exports`) and wired into VS Code `contributes.jsonValidation` for `*.b3-workspace` and `*.b3-setting`.

## 3. Non-Goals

- Do not strip existing build-output metadata (`prefix`, `export`, `variables`, `custom`, `conditions[].desc/custom/variables`) that existing build scripts and custom runtimes depend on.
- Do not omit empty top-level tree containers (`overrides: {}`, `custom: {}`, `variables: { imports: [], locals: [] }`, `prefix: ""`).
- Do not attach `tree.schema.json` globally to `*.json` in VS Code `contributes.jsonValidation` (that would pollute unrelated JSON files such as `package.json` or `tsconfig.json`).
- Do not rewrite legacy sample fixtures under `sample/vars/` or `sample/workdir/subtree*.json` that are used to test legacy parsing/migration.
- Do not silently dirty or auto-write legacy string-version files merely by opening them; upgrade happens on explicit save or batch upgrade.

## 4. Current Behavior

- `webview/shared/json.ts` sorts every object's keys alphabetically with `localeCompare`, renders empty `{}`/`[]` as multi-line blocks, omits trailing newline, and leaves object keys unescaped.
- `webview/shared/tree.ts` (`writeTree`) and `webview/shared/b3build.ts` (`buildProjectWithContext`) write plain `stringifyJson(..., { indent: 2 })` with A-Z ordering.
- `webview/shared/document.ts` (`reduceUpdateTreeMeta`) sorts `variables.imports` and `variables.locals` with `localeCompare` and does not sort `group`.
- `webview/shared/tree-model.ts` (`createNode`) emits empty `input: []` / `output: []` / `condition.custom: {}` if present on in-memory input even though `schema.ts` strips them on read.
- `src/extension.ts` writes starter `node-config.b3-setting` and `workspace.b3-workspace` using A-Z `stringifyJson`.
- No `schemas/` directory or JSON Schema exports exist.

## 5. Proposed Behavior

### 5.1 Canonical Formatting Rules

- Indentation: 2 spaces (`indent: 2`).
- Empty objects serialize inline as `{}`; empty arrays serialize inline as `[]`.
- Pretty-printed outputs (`indent > 0`) end with a single trailing LF (`\n`); compact (`indent: 0`) and inline UI previews (`trailingNewline: false`) omit the trailing newline.
- All string values and object keys are escaped strictly per RFC 8259 (with `\r\n` normalized to `\n`).
- Non-finite numbers (`NaN`, `Infinity`, `-Infinity`) serialize as `null`, `-0` as `0`, and `undefined` inside arrays as `null`.
- Dynamic dictionary keys (`args`, `custom`, `overrides`, `nodeColors`, and any extra keys outside a known schema list) sort deterministically without locale dependence:
  1. Finite numeric keys by numeric value ascending, breaking ties by UTF-16 code-point order (`left < right ? -1 : left > right ? 1 : 0`).
  2. Non-numeric string keys by UTF-16 code-point order.

### 5.2 Semantic Key Order

For any object covered by a schema rule, present known keys appear first in the exact order below, followed by any unknown/script-added keys in deterministic code-point order:

| Structure | Semantic Key Order |
| --- | --- |
| Tree / Built Tree | `version`, `name`, `desc`, `prefix`, `export`, `group`, `variables`, `inheritedVariables`, `custom`, `root`, `overrides` |
| `TreeVariables` | `imports`, `locals` |
| `VarDecl` | `name`, `desc` |
| Node (`NodeData` / `PersistedNodeModel`) | `id`, `name`, `desc`, `uuid`, `path`, `debug`, `disabled`, `input`, `output`, `args`, `conditions`, `children` |
| `ConditionData` | `abort`, `desc`, `variables`, `custom`, `root` |
| `PersistedNodeOverride` | `desc`, `debug`, `disabled`, `input`, `output`, `args`, `conditions` |
| `WorkspaceModel` | `$schema`, `settings`, `files` |
| `WorkspaceModel.settings` | `checkExpr`, `allowNewFunction`, `strictGroup`, `buildScript`, `checkScripts`, `nodeColors`, `customFields` |
| `CustomFieldDefs` | `tree`, `condition` |
| `CustomFieldDef` | `key`, `desc`, `type`, `options`, `default`, `required`, `editable`, `when`, `script` |
| `NodeDef` (`.b3-setting`) | `name`, `type`, `group`, `children`, `status`, `preemptive`, `deferred`, `desc`, `input`, `output`, `args`, `doc`, `icon`, `color` |
| Structured Slot (`input[]` / `output[]`) | `name`, `visible`, `checker` |
| `NodeArg` | `name`, `type`, `desc`, `default`, `oneof`, `visible`, `checker`, `options` |
| `NodeArg.options[]` bucket | `match`, `source` |
| Option item | `name`, `value` |

Notes:
- Objects nested inside arbitrary user-data maps (`args`, `custom`) have no structural rule attached, so keys like `args.root` or `custom.variables` are never misclassified as tree/node schema objects and always sort by deterministic code-point order.
- Condition files carry `inheritedVariables` in memory/virtual tabs only; host files never persist `inheritedVariables`.

### 5.3 Canonical Array Normalization & Idempotency

- `group`: deduplicated and sorted by code-point order (`compareCodePoint`).
- `variables.imports` (tree, condition item, inherited): deduplicated and sorted by code-point order.
- `variables.locals` (tree, condition item, inherited): sorted by `name` then `desc` in code-point order (preserving entries with duplicate names so validation can still report them).
- `createNode` omits empty `input: []`, `output: []`, `children: []`, `conditions: []`, and empty `condition.custom: {}`, matching `schema.ts` read normalization so `serialize(parse(serialize(tree))) === serialize(tree)` holds strictly.
- `overrides` entries preserve explicit `boolean` values (including `false` for `debug` / `disabled`), prune empty `input`/`output`/`args`/`conditions`, and normalize nested `conditions` with the same condition helper.
- Build output (`buildProjectWithContext`) applies canonical sorting to `group`, `variables`, and `conditions[].variables` only when those fields exist on the post-hook tree (never resurrecting fields intentionally deleted by a `BuildScript`), then serializes with `TREE_JSON_ORDER_RULE`.

### 5.4 Numeric Document Version (`3`) and Compatibility

- `DOCUMENT_VERSION` is integer `3` (`export const DOCUMENT_VERSION = 3;`, `export type DocumentVersion = number | string;`).
- `normalizeTreeVersion` (in `webview/shared/schema.ts`) and `getTreeFileVersion` (in `src/editor-session/document/file-version.ts`) accept:
  - Positive integers (`typeof value === "number" && Number.isInteger(value) && value > 0`), e.g. `3`, `4`.
  - Legacy non-empty semver strings (`typeof value === "string" && value.trim()`), e.g. `"2.1.0"`, `"2.8.0"`, `"999.0.0"`.
  - Invalid values (`0`, `-1`, floats like `2.9`, `null`, booleans, empty strings) are rejected by `normalizeTreeVersion` and ignored as non-version metadata by `getTreeFileVersion`.
- `compareDocumentVersion(left, right)` compares versions by mapping integer `n` to tuple `[n, 0, 0]` and semver string `"a.b.c"` to `[a, b, c]`:
  - Any legacy `"1.x.x"` / `"2.x.x"` string compares `< 3`.
  - Integer `3` compares equal to `DOCUMENT_VERSION`.
  - Any integer `>= 4` or semver string `> "3.0.0"` compares `> DOCUMENT_VERSION` and triggers read-only protection in both host (`file-version-guard`) and webview (`saveDocument`).
- `treeDataForPersistence` upgrades missing or `<= DOCUMENT_VERSION` versions to `DOCUMENT_VERSION` (`3`), while preserving strictly newer versions (`> DOCUMENT_VERSION`) in memory so webview save guards continue to refuse saving newer files.

### 5.5 Formal JSON Schemas & Package Distribution

Provide four self-contained JSON Schema Draft 2020-12 files under `schemas/`:

1. `schemas/tree.schema.json`: validates canonical persisted Behavior3 source trees (canonical `version: 3`, legacy semver strings accepted).
2. `schemas/built-tree.schema.json`: validates Behavior3 build output trees (`version` positive integer `>= 1`, expanded subtrees, no `uuid`/`overrides`/`$*`, keeping compatible build metadata).
3. `schemas/workspace.schema.json`: validates `.b3-workspace` files including `settings.customFields` scope rules (`when` only on `tree`, `script` / `default: "$nodeId"` only on `condition`, `required` requiring `default` or `script`).
4. `schemas/node-config.schema.json`: validates `.b3-setting` files in both top-level array and `{ nodes: [...] }` forms, including structured slots, `preemptive`, `deferred`, and legacy/bucketed `options`.

Expose all four schemas in `package.json`:
- `files`: include `"schemas/"`.
- `exports`: expose `"./schemas/tree.schema.json"`, `"./schemas/built-tree.schema.json"`, `"./schemas/workspace.schema.json"`, `"./schemas/node-config.schema.json"`.
- `contributes.jsonValidation`: bind `*.b3-workspace` to `./schemas/workspace.schema.json` and `*.b3-setting` to `./schemas/node-config.schema.json`.

## 6. Design

### 6.1 `webview/shared/json.ts`

- Add `compareCodePoint(left: string, right: string): number`.
- Add `JsonKeyOrder` and recursive `JsonOrderRule` (`keys`, `properties`, `additionalProperties`, `items`).
- Update `keys(o, filter?, ignore?, keyOrder?)` to support leading semantic `keyOrder` and deterministic numeric-then-code-point sorting (replacing `localeCompare`).
- Update `stringifyJson(data, option?)` to accept `{ indent?, precision?, orderRule?, trailingNewline? }`, render `{}` / `[]` inline, escape object keys and strings via RFC 8259 escaping, handle non-finite numbers / `-0` / array `undefined`, fix scientific-notation zero-stripping in `numberToString`, and emit trailing `\n` by default when `indent > 0`.

### 6.2 `webview/shared/serialization-rules.ts`

- Centralize all semantic `JsonOrderRule` definitions (`TREE_JSON_ORDER_RULE`, `NODE_JSON_ORDER_RULE`, `CONDITION_JSON_ORDER_RULE`, `OVERRIDE_ENTRY_JSON_ORDER_RULE`, `NODE_DEFS_JSON_ORDER_RULE`, `WORKSPACE_JSON_ORDER_RULE`).
- Centralize array canonicalizers (`sortCanonicalStringSet`, `sortCanonicalVarDecls`, `canonicalizeTreeVariables`, `canonicalizeBuiltTreeArrays`).
- Provide high-level helpers: `stringifyTreeJson`, `stringifyNodeJson`, `stringifyNodeDefsJson`, `stringifyWorkspaceJson`.

### 6.3 Call-Site Integration

- `webview/shared/b3type.ts`: `copyConditionVariables` sorts `imports` (deduplicated) and `locals` by `compareCodePoint`.
- `webview/shared/tree-model.ts`: `createNode` omits empty `input`/`output`/`condition.custom`, normalizes `condition.desc`.
- `webview/shared/tree.ts`: `treeDataForPersistence` canonicalizes `group`, `variables`, `inheritedVariables`, `root`, and `overrides`; `writeTree` / `serializePersistedTree` delegate to `stringifyTreeJson`.
- `webview/shared/document.ts`: `reduceUpdateTreeMeta` uses `sortCanonicalStringSet` for `group` and `variables.imports` and `sortCanonicalVarDecls` for `variables.locals`.
- `webview/shared/b3build.ts`: `buildProjectWithContext` runs `canonicalizeBuiltTreeArrays(tree)` and writes via `stringifyTreeJson(tree)`.
- `src/extension.ts`: starter project `workspace.b3-workspace` uses `stringifyWorkspaceJson`, `createNodeConfigFromBuiltins` sorts by `compareCodePoint` and uses `stringifyNodeDefsJson`.
- `webview/commands/controller-mutation-commands.ts` (`copyNode`) and `webview/features/inspector/inspector-form-values.ts` (`rawNodeJson`): use `stringifyNodeJson(..., { trailingNewline: false })`.

### 6.4 Sample & Baseline Sync

- Bump `package.json` extension version to `3.2.0`.
- Re-serialize current sample trees `sample/workdir/hero.json` and `sample/workdir/monster.json` with `version: 3` and the canonical serializer while leaving legacy migration samples (`sample/vars/*`, `2.1.0` subtrees) untouched.
- Sync `docs/spec/11-document-model.md`, `docs/spec/17-editor-semantics.md`, and `docs/spec/README.md`.

## 7. Implementation Plan

1. Implement `webview/shared/json.ts` improvements and `webview/shared/serialization-rules.ts`.
   - Exit: `npm run check` passes.
2. Wire canonical serialization across `b3type.ts`, `tree-model.ts`, `tree.ts`, `document.ts`, `b3build.ts`, `src/extension.ts`, `controller-mutation-commands.ts`, and `inspector-form-values.ts`.
   - Exit: existing 225 shared tests pass without regression.
3. Author all 4 JSON Schema files under `schemas/` and update `package.json`.
   - Exit: schemas parse cleanly and cover every field accepted by `schema.ts` and `custom-fields.ts`.
4. Add dedicated shared tests (`test/shared-tests/canonical-serialization-shared-tests.ts`) validating:
   - Semantic key ordering for tree, node, condition, override, VarDecl, workspace, and node-config;
   - Arbitrary nested `args`/`custom` objects (including keys named `root`/`children`/`variables`) staying code-point sorted;
   - Code-point ordering for mixed-case keys (e.g. `overrides` UUIDs), RFC 8259 key/string escaping, empty `{}`/`[]`, trailing `\n`, non-finite numbers / `-0` / large scientific numbers / array `undefined`;
   - Set-array canonicalization (`group`, `variables`, `conditions[].variables`) and strict parse→serialize→parse→serialize idempotency;
   - Built-tree serialization preserving build-script compatibility while enforcing semantic key order;
   - Schema validation (both positive and negative cases, plus real `sample/` files and freshly serialized/built trees) using a real Draft 2020-12 validator helper in tests.
5. Re-serialize `sample/workdir/hero.json` and `sample/workdir/monster.json`, sync baseline specs (`11-document-model.md`, `17-editor-semantics.md`, `README.md`), and run full checks (`npm run check`, `npm run test:shared`, `npm run build`, `npm run format:check`).

## 8. Testing Plan

- Automated shared test suite: `npm run test:shared` (existing 225 tests + new `canonical-serialization-shared-tests.ts`).
- TypeScript checks: `npm run check`.
- Production bundle build: `npm run build`.
- Formatting check: `npm run format:check`.
- Dry-run npm pack inspection (`npm run pack:npm`) to verify `schemas/*.schema.json` are included.

## 9. Acceptance Criteria

- Serialized tree files list top-level keys in `version` → `name` → `desc` → `prefix` → `export` → `group` → `variables` → `custom` → `root` → `overrides` order, and node keys in `id` → `name` → `desc` → `uuid` → `path` → `debug` → `disabled` → `input` → `output` → `args` → `conditions` → `children` order.
- Empty objects/arrays serialize as `{}` / `[]`, pretty-printed files end with `\n`, and all dynamic keys and set arrays (`group`, `variables.imports`, `variables.locals`, `conditions[].variables`) sort by locale-independent code-point order.
- `serializePersistedTree(parsePersistedTreeContent(serializePersistedTree(tree))) === serializePersistedTree(tree)` holds for complex trees with conditions, overrides, custom fields, and subtrees.
- Built trees written by `behavior3-build` follow the same human-readable semantic order and pass `schemas/built-tree.schema.json`.
- All 4 JSON Schema files exist under `schemas/`, are exported in `package.json`, and validate both valid and invalid fixtures accurately in automated tests.
- `npm run check`, `npm run test:shared`, `npm run build`, and `npm run format:check` all pass.

## 10. Risks and Rollback

- **Older `<= 3.1.1` editors opening `version: 3` files**: Published `<= 3.1.1` editors require `typeof version === "string"` and will reject opening integer-version files with a parse error rather than a read-only warning, prompting users to upgrade to `3.2.0`. This prevents silent data loss or accidental overwrite.
- **One-time Git diff on existing trees when next saved**: Existing `2.8.0` files saved in A-Z order will upgrade `version` to `3` and reorder keys on their next save. Opening legacy files does not mark them dirty.
- **Watcher echo suppression**: `TreeEditorDocument` matches self-writes via raw string, normalized line endings, and `canonicalJson` (`stringifyJson(JSON.parse(content))`); all three remain consistent after this change.
- **Rollback**: Restore `DOCUMENT_VERSION = "2.8.0"` (keeping numeric version reader compatibility if any `version: 3` files exist) or revert the commit cleanly.
