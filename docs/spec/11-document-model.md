# Document Model

## 目标

本文件描述当前实现中的文档真源、宿主文档镜像、subtree 缓存、override 语义与 history/save/reload 模型。

核心原则：

- webview 内可写的结构化树只有一份：`documentStore.persistedTree`
- extension-host 内可写的序列化文本只有一份：`TreeEditorDocument.content`
- extension-host 的 `TreeEditorDocument.sessionState` 是 dirty、save、history 与 reload conflict 的权威会话元数据
- resolved graph、图视图模型、变量高亮和搜索结果都属于派生数据

## 主文档持久化模型

### PersistedTreeModel

`PersistedTreeModel` 是当前主文档的结构化表示，字段以 [`contracts.ts`](../../webview/shared/contracts.ts) 为准。

基础 tree/model TypeScript 形状由 [`b3type.ts`](../../webview/shared/b3type.ts) 直接持有，`contracts.ts` 在此基础上定义 host/webview 稳定 DTO。

- `version`
- `name`
- `prefix`
- `desc`
- `export`
- `group`。树启用的节点分组；节点分组的校验和 `settings.strictGroup` 见 `17-editor-semantics.md`
- `variables.imports`
- `variables.locals`
- `custom`。解析时原样读入，不补任何字段。`.b3-workspace` 的 `settings.customFields` 声明的必填字段由编辑修改补上（见 `17-editor-semantics.md`），构建和 CLI 不补
- `root`
- `overrides`

说明：

- `version` 是持久化模型的规范字段，从扩展 `3.2.0` 起改为正整数递增（当前 `DOCUMENT_VERSION = 3`）；若 legacy tree 文件缺少该字段或为旧 semver 字符串（如 `"2.1.0"`、`"2.8.0"`），读取时自动兼容并归一化为当前 `DOCUMENT_VERSION`，下次写回再显式落盘；比当前版本更新的整数或字符串版本会触发只读保护并保留原版本号。

### PersistedNodeModel

当前实现中每个 persisted node 至少可能包含：

- `uuid`
- `id`
- `name`
- `desc`
- `args`
- `input`
- `output`
- `children`
- `debug`
- `disabled`
- `path`
- `conditions`
- `$status`

其中：

- `uuid` 是稳定结构锚点
- `id` 是面向展示或兼容旧数据的字段，不再被视为唯一运行时主键
- `path` 表示该节点引用了外部 subtree 文件
- `conditions` 是 behavior3 2.0 的条件数组，每项为 `{ abort, desc?, custom?, variables?, root }`。`variables` 是条件树自己的变量（形状同树的 `variables`，只给编辑器用，运行时忽略，见 `condition-file-host-variables.md`）。`root` 是一棵普通格式的条件树，不是 `children` 的成员，可以带 `path` 引用 subtree。`abort` 只能是 `none`、`self`、`lower`、`both`，缺省为 `none`，其他取值读入时报错。`custom` 是普通的自定义数据（运行时忽略），值的格式和树的 `custom` 相同，编辑器不管理其中任何键，原样读写和导出。任何节点都可以带条件；条件树内部不能再带条件
- 遍历顺序是节点、它的条件树、它的子节点，和运行时一致。保存时的 id 回写、subtree 路径收集、override 清理和导出都按这个顺序包括条件树里的节点
- 编号：主树节点按节点、子节点的顺序从 1 编号，条件树不占号；宿主第 n 项（从 1 数）条件树里的节点编号为 `<宿主 id>.<n>-<k>`，`k` 在这棵条件树内按节点、子节点的顺序从 1 数（例如 `2.1-1`）。保存的 id 不带树 `prefix`，画布和构建产物带（`H2.1-1`）。规则在 `webview/shared/condition-ids.ts`
- `$status` 是物化后按 nodeDefs 和子节点状态计算出的位标记

## Webview 文档态

### DocumentState

`documentStore` 当前持有：

- `persistedTree`
- `dirty`
- `alertReload`
- `pendingExternalContent`

语义：

- `dirty`
  - 宿主权威 document session 回推的脏状态 projection，不在 webview 本地独立计算
- `alertReload`
  - 表示检测到了外部文件变化，但当前文档仍有未保存修改
- `pendingExternalContent`
  - 保存冲突时宿主带回的磁盘内容快照
- webview 不再镜像 `history`、`historyIndex`、`lastSavedSnapshot` 或 host history 游标
  - 这些 save/history 元数据只保留在宿主 `sessionState` 与 host protocol payload 中

## Extension-host 文档态

### TreeEditorDocument

宿主侧的 `TreeEditorDocument` 维护：

- `content`
- `isDirty`
- `sessionState`
- 自身写盘抑制队列 `_ownFileWrites`

语义：

- `content` 是 VS Code custom editor 生命周期看到的文档文本
- `sessionState` 维护当前主文档的 `dirty`、`lastSavedSnapshot`、`historyIndex/historyLength`、reload conflict 元数据
- webview 发来的 `saveDocument` / `undo` / `redo` 只表达 intent，由宿主 session 自己执行并回推结果
- `mutateDocument` 发来的主文档 mutation 先由宿主尝试提交；其中 `updateTreeMeta/updateNode/performDrop/pasteNode/insertNode/replaceNode/deleteNode` 优先走 shared reducer，`saveSelectedAsSubtree` 也已由宿主直接处理保存副作用与主树 link 回写
- `updateNode` intent 现在显式携带 `currentNodeSnapshot`，必要时再携带 `detachedSubtreeRoot`，让 host reducer 不再依赖宿主侧“当前选中节点”瞬时状态
- 宿主监听到文件变化时，会用 `_ownFileWrites` 区分“自己刚写出的变更”和“真正的外部变化”

这意味着：

- webview 内以 `persistedTree` 作为 host snapshot 的结构化 projection，用于 graph/Inspector 渲染与 intent payload context
- 宿主侧以 `content` 为磁盘写入真源
- 宿主 session 负责 save/undo/redo/dirty，以及已迁入 host 的 sidebar/canvas mutation intent 的权威提交状态
- 二者必须通过规范化序列化保持同步

## Workspace 依赖态

`workspaceStore` 当前包含这些与文档相关但非主文档真源的数据：

- `nodeDefs`
- `groupDefs`
- `allFiles`
- `settings`
- `usingVars`
- `usingGroups`
- `importDecls`
- `subtreeDecls`
- `subtreeSources`
- `nodeCheckDiagnostics`

### subtreeSources

`subtreeSources` 是主树可达 subtree 的缓存快照：

- key：`WorkdirRelativeJsonPath`
- value：
  - `PersistedTreeModel`
  - `null`：文件缺失或不可读
  - `{ error: "invalid-subtree" }`：文件存在但不可解析

该缓存由 controller 通过 host `readFile` 递归加载，不由图层主动维护。加载缓存是读路径；若 legacy subtree 需要稳定 id 或字段迁移，写回会被延后到主文档保存流程。缺失 `uuid` 的 legacy 节点按文件路径与节点位置确定性生成，保证多个父树引用同一 subtree 时收敛到同一组稳定 id。

## Selection 与 Inspector 投影视图

`selectionStore` 持有：

- `selectedTree`
- `selectedNodeKey`
- `selectedNodeRef`
- `selectedNodeSnapshot`

说明：

- `selectedTree` / `selectedNodeRef` 是宿主共享 selection 在当前 webview 的本地 projection
- 普通 editor 选中 intent 不会直接改写这些 authority 字段；它们只随宿主 `selection` snapshot 收敛
- `selectedNodeSnapshot` 是给 Inspector 使用的编辑投影
- 当前节点对应的 nodeDef 由 Inspector 按 `selectedNodeSnapshot.data.name` 从 `workspaceStore.nodeDefs` 派生，不作为 selection state 单独存储
- 这些都不是主文档真源，只是当前 resolved graph 的投影视图

`graphUiStore` 持有：

- `activeVariableNames`
- `search`
- `selectionVisualHint`

说明：

- 它们都是 webview-local graph UI state，不属于 host 共享 authority
- `activeVariableNames` 驱动变量高亮
- `search` 驱动 search overlay、结果列表与当前结果 index
- `selectionVisualHint` 是 host snapshot 收敛前的 graph-only transient selection hint
- 这些状态可以在 reload/reset 时整体清空，而不影响 committed host selection projection

### 条件文件

- 节点的每一项条件都可以作为虚拟文件 `behavior3-condition:/<宿主文件名>/<宿主节点 uuid>/condition-<条件根节点 uuid>.json?host=<宿主文件完整路径>`（按条件根节点 uuid 定位这一项，宿主里调整顺序不影响）在独立标签页里编辑。它是一份独立的 `TreeEditorDocument`，有自己的 dirty 和撤销记录
- 它的内容由宿主文件生成：根节点是条件树，`prefix`、`group`、`variables`、`overrides` 复制宿主文件。宿主的 `variables` 放在条件文件的 `inheritedVariables` 里（只读），条件文件的 `variables` 是这项条件自己的变量（条件项的 `variables`）。保存时把根节点、`overrides` 和条件自己的变量通过 `setConditionRoot` 写回宿主文件（`prefix`、`group`、宿主的变量由宿主决定，只读、不写回），宿主文件已打开时进入它的 history 并变成 dirty（宿主原来没有未保存修改时随即保存宿主），否则直接写盘
- 宿主文件内容变化后，打开的条件文件按外部修改重新读取

## Override Model

当前实现中，subtree 内部节点的可编辑结果存放在主树 `overrides` 上。

### key

- `sourceStableId`

### value

- `desc`
- `input`
- `output`
- `args`
- `debug`
- `disabled`
- `conditions`

### 规则

1. override 只用于 subtree 内部节点，不用于主树节点。
2. override 表达的是“相对 subtree 原始节点的差异”。
3. 对 `debug` / `disabled` 这类 boolean 字段，override 比较按有效布尔状态进行；当源值为 `true` 且当前值显式关闭时，主文档 override 必须保留 `false`。
4. 若差异为空，应删除对应 override 条目。
5. override 不会直接回写 subtree 源文件。
6. 若某个 override 对应的 subtree 源节点已不再从当前主树可达，则宿主在可完整解析当前 reachable subtree graph 时应清理该条目。
7. `conditions` 覆盖只能写上或替换整个数组。省略该字段表示沿用子树源，不能用来把源文件里已有的条件清掉。

## History 与 Dirty

### 推进 history 的操作

- `updateTreeMeta`
- `updateNode`
- `attachCondition`
- `removeCondition`
- `setConditionRoot`（条件文件保存时由宿主发起）
- `performDrop`
- `copyNode`
- `pasteNode`
- `insertNode`
- `replaceNode`
- `deleteNode`
- `saveSelectedAsSubtree` 造成的主树变化

### 不推进 history 的操作

- selection 变化
- search 条件变化
- variable focus 变化
- graph-only selection hint 变化
- 视口变化
- 图纯视觉刷新
- 宿主推送的主题、变量声明、nodeDefs 热更新

### Dirty 规则

- 宿主 session 的 dirty 由“当前宿主快照是否等于 lastSavedSnapshot”决定
- webview `documentStore.dirty` 只通过 `documentSnapshotChanged.documentSession` 镜像宿主 dirty
- dirty 不是独立于快照的第二份手工业务真源

## Save / Revert / Reload

### Save

保存路径：

1. webview 发送 `saveDocument` intent
2. 宿主在写盘前按当前主树解析结果回写主树节点 `id`
3. 宿主收集当前可达 legacy subtree 的规范化写回，并在同一次保存动作内显式写回这些 subtree 文件
4. 宿主保存当前规范化后的 `TreeEditorDocument.content`
5. 成功后更新宿主 `sessionState.lastSavedSnapshot` 与当前 history 游标快照
6. 宿主广播带当前 `selection` 的 `documentSnapshotChanged(syncKind: "reload")`

### Undo / Redo

1. webview 发送 `undo` 或 `redo` intent
2. 宿主在 `sessionState.history` 上推进 history 游标
3. 宿主更新 `TreeEditorDocument.content` / `isDirty`
4. 宿主广播带当前 `selection` 的 `documentSnapshotChanged(syncKind: "update")`

### Revert

- 宿主重新读取磁盘内容
- webview 通过带当前 `selection` 的 `documentSnapshotChanged(syncKind: "reload")` 强制应用宿主快照
- history 以磁盘快照重置

### External Reload Conflict

- 外部文件变化到达且当前无未保存修改：静默 reload
- 外部文件变化到达且当前 dirty：仅设置 `alertReload` 与 `pendingExternalContent`

## 文档规范化

写回磁盘前会做当前实现要求的规范化：

1. 尝试按行为树模型重新解析/序列化
2. legacy tree 若缺少 `version`，内存模型会先补成当前文档版本，并在后续写回时显式落盘
3. 主文档 `name` 与目标文件名保持一致
4. subtree 文件在加载时若缺少稳定 id，会在内存模型中按确定性规则补齐；磁盘回写只在主文档保存时发生
5. 写回主文档前，若当前 reachable subtree graph 可完整解析，应清理已不可达的 stale `overrides`
6. persisted node 若没有任何内联子节点、输入/输出槽或非空条件 `custom`，写回结果应省略对应空字段；树顶层继续保留固定骨架（空容器以单行 `{}` / `[]` 输出），pretty-printed JSON 统一采用 2 空格缩进与文件尾 `\n`
7. 序列化键序采用人类可读的语义顺序（定义于 [`serialization-rules.ts`](../../webview/shared/serialization-rules.ts)）：
   - 树顶层：`version` → `name` → `desc` → `prefix` → `export` → `group` → `variables`（`imports` → `locals`，每项 `name` → `desc`）→ `inheritedVariables`（仅条件文件）→ `custom` → `root` → `overrides`
   - 节点：`id` → `name` → `desc` → `uuid` → `path` → `debug` → `disabled` → `input` → `output` → `args` → `conditions`（每项 `abort` → `desc` → `variables` → `custom` → `root`）→ `children`
   - `overrides` 条目：`desc` → `debug` → `disabled` → `input` → `output` → `args` → `conditions`
   - 动态字典键（`args`、`custom`、`overrides`、`nodeColors` 及扩展字段）按跨平台一致的数字升序 + UTF-16 码点序（`compareCodePoint`）排列，不依赖系统 locale
8. 无顺序语义的声明数组在规范化与写盘时统一按码点序排序：`group`（去重）、`variables.imports`（去重）、`variables.locals`（按 `name` 再按 `desc`）以及条件项自己的 `variables`；`children`、`conditions`、`input`、`output` 严格保留原顺序
9. 正式的对外 JSON Schema 契约（Draft 2020-12）位于 [`schemas/`](../../schemas/)（`tree.schema.json`、`built-tree.schema.json`、`workspace.schema.json`、`node-config.schema.json`），随 npm 包与扩展一并发布

## 不变量

1. 任意时刻，webview 里只有一份可写 `persistedTree`。
2. 任意时刻，宿主里只有一份代表当前 custom editor 内容的 `TreeEditorDocument.content`。
3. `subtreeSources`、resolved graph、Inspector snapshot、graph model 都可以丢弃并重建。
4. 图层和侧栏都不能绕过 controller 或宿主会话直接写磁盘。
5. save、undo、redo 必须先进入宿主 document session。
