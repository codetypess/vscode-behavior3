/**
 * Stable internal DTO surface shared by host, webview runtime, domain helpers,
 * and adapters. UI and VS Code transport code should normalize data before it
 * crosses into these shapes.
 */
import type {
    AbortMode,
    ConditionData,
    CustomFieldDefs,
    DocumentVersion,
    NodeDef,
    VarDecl,
    ImportDecl,
} from "./b3type";
import type { NodeFieldKind } from "./b3build-model";

export type { AbortMode, ConditionData, DocumentVersion, NodeDef, VarDecl, ImportDecl };

export type PersistedConditionData = ConditionData<PersistedNodeModel>;

declare const workdirRelativeJsonPathBrand: unique symbol;

export type AbsoluteFsPath = string;
export type WorkdirRelativeJsonPath = string & {
    readonly [workdirRelativeJsonPathBrand]: true;
};

export interface PersistedNodeModel {
    uuid: string;
    id: string;
    name: string;
    desc?: string;
    args?: Record<string, unknown>;
    input?: string[];
    output?: string[];
    children?: PersistedNodeModel[];
    debug?: boolean;
    disabled?: boolean;
    path?: WorkdirRelativeJsonPath;
    $status?: number;
    conditions?: PersistedConditionData[];
}

export type PersistedNodeOverride = Pick<
    PersistedNodeModel,
    "desc" | "input" | "output" | "args" | "debug" | "disabled" | "conditions"
>;

export interface PersistedTreeModel {
    version: DocumentVersion;
    name: string;
    prefix: string;
    desc?: string;
    export?: boolean;
    group: string[];
    variables: {
        imports: WorkdirRelativeJsonPath[];
        locals: VarDecl[];
    };
    /** Condition files only: the host tree's variables, usable but not editable there. */
    inheritedVariables?: PersistedTreeModel["variables"];
    custom: Record<string, string | number | boolean | object>;
    root: PersistedNodeModel;
    overrides: Record<string, PersistedNodeOverride>;
}

export interface Settings {
    allowNewFunction: boolean;
    checkExpr: boolean;
    subtreeEditable: boolean;
    language: "zh" | "en";
    theme: "dark" | "light";
    inspectorMode: "sidebar" | "embedded";
    nodeColors?: Record<string, string>;
    customFields: CustomFieldDefs;
    /** `settings.strictGroup` in `.b3-workspace`. */
    strictGroup: boolean;
    /** The document is a condition file, numbered from its root's id in the host. */
    conditionFile: boolean;
}

export interface HostDocumentSessionState {
    dirty: boolean;
    historyIndex: number;
    historyLength: number;
    lastSavedSnapshot: string | null;
    alertReload: boolean;
    pendingExternalContent: string | null;
}

export interface HostInitPayload {
    filePath: string;
    workdir: string;
    content: string;
    nodeDefs: NodeDef[];
    allFiles: WorkdirRelativeJsonPath[];
    settings: Settings;
    documentSession: HostDocumentSessionState;
    selection: HostSelectionState;
}

export interface HostVarsPayload {
    usingVars: Record<string, VarDecl>;
    allFiles?: WorkdirRelativeJsonPath[];
    importDecls: ImportDecl[];
    subtreeDecls: ImportDecl[];
    /** The variables of each file a condition imports, imports of imports included. */
    conditionImportVars: Record<string, VarDecl[]>;
}

export interface NodeInstanceRef {
    instanceKey: string;
    displayId: string;
    // Structural identity points at the slot in the main tree; source identity points at copied/subtree content.
    structuralStableId: string;
    sourceStableId: string;
    // Subtree context lets host reducers distinguish an external source node from its rendered reference.
    sourceTreePath: WorkdirRelativeJsonPath | null;
    subtreeStack: WorkdirRelativeJsonPath[];
}

/** Host snapshot authority is limited to shared tree/node selection. */
export type HostSelectionState =
    | { kind: "tree" }
    | { kind: "node"; ref: NodeInstanceRef }
    | { kind: "condition"; ref: NodeInstanceRef; index: number };

/** Committed document fanout; local graph UI state such as variable focus is excluded. */
export interface HostDocumentSnapshot {
    content: string;
    documentSession: HostDocumentSessionState;
    selection: HostSelectionState;
    syncKind: "update" | "reload";
}

export interface EditNode {
    ref: NodeInstanceRef;
    data: PersistedNodeModel;
    effectiveArgs?: Record<string, unknown>;
    prefix: string;
    activeChildCount: number;
    disabled: boolean;
    subtreeNode: boolean;
    subtreeEditable: boolean;
    subtreeOriginal?: PersistedNodeModel;
    resolutionError?: "missing-subtree" | "invalid-subtree" | "cyclic-subtree";
    /** Number of condition items on the node. */
    conditionCount?: number;
    /** The parent `lower`/`both` conditions rely on; `null` for the root. */
    conditionParent?: { name: string; preemptive?: boolean } | null;
    /** The node runs in the condition tree of a condition file, so it can't be `deferred`. */
    inConditionTree?: boolean;
}

export interface DocumentState {
    persistedTree: PersistedTreeModel | null;
    dirty: boolean;
    alertReload: boolean;
    pendingExternalContent: string | null;
}

export interface WorkspaceState {
    filePath: string;
    workdir: string;
    nodeDefs: NodeDef[];
    groupDefs: string[];
    allFiles: WorkdirRelativeJsonPath[];
    settings: Settings;
    themeVersion: number;
    usingVars: Record<string, VarDecl> | null;
    usingGroups: Record<string, boolean> | null;
    importDecls: ImportDecl[];
    subtreeDecls: ImportDecl[];
    /** The variables of each file a condition imports, for checking condition trees. */
    conditionImportVars: Record<string, VarDecl[]>;
    subtreeSources: Record<WorkdirRelativeJsonPath, SubtreeSourceCacheEntry>;
    nodeFieldDiagnostics: Record<string, NodeFieldDiagnostic[]>;
    selectedNodeFieldVisibility: NodeFieldVisibilityState;
}

export interface SelectionState {
    selectedTree: { filePath: string } | null;
    selectedNodeKey: string | null;
    selectedNodeRef: NodeInstanceRef | null;
    selectedNodeSnapshot: EditNode | null;
    /** Which inspector the current node selection should show. */
    inspectorSurface: "node" | "condition" | null;
    /** The condition item the condition inspector shows; 0 unless a condition is selected. */
    selectedConditionIndex: number;
}

export interface GraphUiSearchState {
    open: boolean;
    mode: "content" | "id";
    query: string;
    caseSensitive: boolean;
    focusOnly: boolean;
    results: string[];
    index: number;
}

export interface GraphUiState {
    /** Editor-local visual focus, optionally set by a fresh variable-focus relay. */
    activeVariableNames: string[];
    selectionVisualHint: GraphSelectionState | null;
    search: GraphUiSearchState;
}

export interface UpdateTreeMetaInput {
    desc?: string;
    prefix?: string;
    export?: boolean;
    group: string[];
    custom?: Record<string, string | number | boolean>;
    variables: {
        imports: string[];
        locals: VarDecl[];
    };
}

export interface UpdateNodeInput {
    target: NodeInstanceRef;
    data: {
        name: string;
        desc?: string;
        args?: Record<string, unknown>;
        input?: string[];
        output?: string[];
        debug?: boolean;
        disabled?: boolean;
        path?: string;
        conditions?: PersistedConditionData[];
    };
    currentNodeSnapshot?: {
        data: PersistedNodeModel;
        subtreeNode: boolean;
        subtreeOriginal?: PersistedNodeModel;
    };
    detachedSubtreeRoot?: PersistedNodeModel;
}

export interface DropIntent {
    source: NodeInstanceRef;
    target: NodeInstanceRef;
    position: "before" | "after" | "child";
}

export interface TargetNodeMutationInput {
    target: NodeInstanceRef;
}

export interface ClipboardNodeMutationInput {
    target: NodeInstanceRef;
    snapshot: PersistedNodeModel;
}

export interface SaveSelectedAsSubtreeInput {
    target: NodeInstanceRef;
    subtreeRoot: PersistedNodeModel;
    suggestedBaseName: string;
}

export interface ReadFileResponse {
    content: string | null;
}

export interface SaveSubtreeResponse {
    success: boolean;
    error?: string;
}

export interface SaveSubtreeAsResponse {
    savedPath: WorkdirRelativeJsonPath | null;
    error?: string;
}

export interface SaveDocumentResponse {
    success: boolean;
    error?: string;
}

export interface RevertDocumentResponse {
    success: boolean;
    error?: string;
}

export interface NodeFieldValidationNode {
    instanceKey: string;
    treePath: WorkdirRelativeJsonPath | null;
    node: PersistedNodeModel;
}

export interface NodeFieldVisibilityTarget {
    treePath: WorkdirRelativeJsonPath | null;
    node: PersistedNodeModel;
}

export interface NodeFieldVisibilityState {
    args: Record<string, boolean>;
    input: Record<number, boolean>;
    output: Record<number, boolean>;
}

export interface NodeFieldDiagnostic {
    instanceKey: string;
    fieldKind: NodeFieldKind;
    fieldName: string;
    fieldIndex?: number;
    checker: string;
    message: string;
}

export interface ValidateNodeFieldsResponse {
    diagnostics: NodeFieldDiagnostic[];
    error?: string;
}

export interface ResolveNodeFieldVisibilityResponse {
    visibility: NodeFieldVisibilityState;
    error?: string;
}

export interface AttachConditionInput {
    target: NodeInstanceRef;
    entryName: string;
    currentNodeSnapshot?: UpdateNodeInput["currentNodeSnapshot"];
}

export interface RemoveConditionInput {
    target: NodeInstanceRef;
    index: number;
    currentNodeSnapshot?: UpdateNodeInput["currentNodeSnapshot"];
}

export interface MoveConditionInput {
    target: NodeInstanceRef;
    index: number;
    direction: "up" | "down";
    currentNodeSnapshot?: UpdateNodeInput["currentNodeSnapshot"];
}

/** Host-only write-back from a condition file into one condition item of its host node. */
export interface SetConditionRootInput {
    hostStableId: string;
    index: number;
    desc?: string;
    root: PersistedNodeModel;
    custom?: ConditionData<PersistedNodeModel>["custom"];
    overrides: PersistedTreeModel["overrides"];
    /** The condition tree's own variables. */
    variables?: PersistedTreeModel["variables"];
}

export type DocumentMutation =
    | { type: "updateTreeMeta"; payload: UpdateTreeMetaInput }
    | { type: "updateNode"; payload: UpdateNodeInput }
    | { type: "attachCondition"; payload: AttachConditionInput }
    | { type: "removeCondition"; payload: RemoveConditionInput }
    | { type: "moveCondition"; payload: MoveConditionInput }
    | { type: "setConditionRoot"; payload: SetConditionRootInput }
    | { type: "performDrop"; payload: DropIntent }
    | { type: "pasteNode"; payload: ClipboardNodeMutationInput }
    | { type: "insertNode"; payload: TargetNodeMutationInput }
    | { type: "replaceNode"; payload: ClipboardNodeMutationInput }
    | { type: "deleteNode"; payload: TargetNodeMutationInput }
    | { type: "saveSelectedAsSubtree"; payload: SaveSelectedAsSubtreeInput };

export interface DocumentMutationResponse {
    success: boolean;
    error?: string;
}

export type InspectorHostCommandId =
    | "behavior3.build"
    | "behavior3.toggleInspectorNodeJson"
    | "behavior3.createProject";

export type HostEvent =
    | { type: "init"; payload: HostInitPayload }
    | { type: "documentSnapshotChanged"; snapshot: HostDocumentSnapshot }
    /** Normalized editor-local variable-focus event from a raw `relayFocusVariable` message. */
    | { type: "focusVariable"; names: string[] }
    /** Normalized editor-local node reveal event from a raw `relayFocusNode` message. */
    | { type: "focusNode"; target: NodeInstanceRef }
    | { type: "themeChanged"; theme: Settings["theme"] }
    | { type: "subtreeFileChanged" }
    | { type: "inspectorContextCleared" }
    | { type: "toggleInspectorNodeJson" }
    | { type: "settingLoaded"; nodeDefs: NodeDef[]; settings?: Partial<Settings> }
    | { type: "varDeclLoaded"; payload: HostVarsPayload }
    | { type: "buildResult"; success: boolean; message: string };

export interface ResolvedNodeModel {
    ref: NodeInstanceRef;
    parentKey: string | null;
    childKeys: string[];
    depth: number;
    renderedIdLabel: string;
    name: string;
    desc?: string;
    args?: Record<string, unknown>;
    input?: string[];
    output?: string[];
    children?: Array<{ disabled?: boolean }>;
    debug?: boolean;
    disabled?: boolean;
    path?: WorkdirRelativeJsonPath;
    $status?: number;
    subtreeNode: boolean;
    subtreeEditable: boolean;
    subtreeOriginal?: PersistedNodeModel;
    resolutionError?: "missing-subtree" | "invalid-subtree" | "cyclic-subtree";
    /** Root names of the node's condition items, in order. */
    attachedConditionNames: string[];
    /** Persisted `conditions` of the node (overrides applied, subtree paths not expanded). */
    conditions?: PersistedConditionData[];
}

export interface ResolvedDocumentGraph {
    rootKey: string;
    nodesByInstanceKey: Record<string, ResolvedNodeModel>;
    nodeOrder: string[];
}

export interface ResolveGraphResult {
    graph: ResolvedDocumentGraph;
    mainTreeDisplayIdsByStableId: Record<string, string>;
}

export interface InvalidSubtreeSource {
    error: "invalid-subtree";
}

export type SubtreeSourceCacheEntry = PersistedTreeModel | InvalidSubtreeSource | null;

export interface GraphEdgeVM {
    key: string;
    sourceKey: string;
    targetKey: string;
}

export interface GraphNodeVM {
    ref: NodeInstanceRef;
    parentKey: string | null;
    childKeys: string[];
    depth: number;
    renderedIdLabel: string;
    title: string;
    subtitle?: string;
    typeLabel: string;
    icon?: string;
    nodeStyleKind: "Composite" | "Decorator" | "Condition" | "Action" | "Other" | "Error";
    accentColor?: string;
    debug: boolean;
    disabled: boolean;
    hasOverride: boolean;
    subtreeNode: boolean;
    subtreePath?: WorkdirRelativeJsonPath;
    statusBits: number;
    inputs: Array<{ label: string; variable?: string }>;
    outputs: Array<{ label: string; variable?: string }>;
    argsText?: string;
    /** Condition cards stacked above the node, first item on top. */
    /** `invalid`: on a tree root, `lower`/`both` without a preemptive parent, or a condition */
    /** tree node failing validation (build errors). Any invalid item makes the node an error. */
    /** `desc`: the condition root's description, or its node definition's when it has none. */
    /** `abortInvalid`: only the first two, where the abort mode has no scope to show. */
    attachedConditions: Array<{
        name: string;
        desc?: string;
        abort: AbortMode;
        invalid?: boolean;
        abortInvalid?: boolean;
    }>;
}

export interface ResolvedGraphModel {
    rootKey: string;
    nodes: GraphNodeVM[];
    edges: GraphEdgeVM[];
}

export interface GraphSelectionState {
    selectedNodeKey: string | null;
    /** The selected node's condition card the inspector shows, if any. */
    selectedConditionIndex?: number | null;
}

export interface GraphHighlightState {
    activeVariableNames: string[];
    variableHits: Record<string, Array<"input" | "output" | "args">>;
}

export interface GraphSearchState {
    query: string;
    mode: "content" | "id";
    caseSensitive: boolean;
    focusOnly: boolean;
    resultKeys: string[];
    activeResultIndex: number;
}

export interface GraphViewport {
    zoom: number;
    x: number;
    y: number;
}

export interface VariableHotspotClick {
    kind: "input" | "output";
    variableNames: string[];
}

export interface GraphEventHandlers {
    onCanvasSelected(): void;
    onNodeSelected(
        node: NodeInstanceRef,
        opts?: {
            force?: boolean;
            via?: "click" | "contextMenu" | "restore";
            clearVariableFocus?: boolean;
            surface?: "node" | "condition";
            conditionIndex?: number;
        }
    ): void;
    onNodeDoubleClicked(
        node: NodeInstanceRef,
        source?: "body" | "condition",
        conditionIndex?: number
    ): void;
    onVariableHotspotClicked(node: NodeInstanceRef, payload: VariableHotspotClick): void;
    onDropCommitted(intent: DropIntent): Promise<void>;
}

export interface HostAdapter {
    connect(onMessage: (msg: HostEvent) => void): () => void;
    sendReady(): void;
    undo(): void;
    redo(): void;
    mutateDocument(mutation: DocumentMutation): Promise<DocumentMutationResponse>;
    selectTree(): void;
    selectNode(
        target: NodeInstanceRef,
        surface?: "node" | "condition",
        conditionIndex?: number
    ): void;
    /** Send a raw `requestFocusVariable` message; callers must not treat it as persisted state. */
    requestFocusVariable(names: string[]): void;
    /** Ask the host to open this node's condition file in its own tab. */
    requestOpenConditionFile(target: NodeInstanceRef, rootUuid: string): void;
    sendRequestSetting(): void;
    sendBuild(opts?: { buildScriptDebug?: boolean }): void;
    executeInspectorHostCommand(command: InspectorHostCommandId): void;
    validateNodeFields(
        content: string,
        treePath: string,
        nodes: NodeFieldValidationNode[]
    ): Promise<ValidateNodeFieldsResponse>;
    resolveNodeFieldVisibility?(
        content: string,
        treePath: string,
        target: NodeFieldVisibilityTarget
    ): Promise<ResolveNodeFieldVisibilityResponse>;
    saveDocument(): Promise<SaveDocumentResponse>;
    revertDocument(): Promise<RevertDocumentResponse>;
    readFile(
        path: WorkdirRelativeJsonPath,
        opts?: { openIfSubtree?: boolean; openSelection?: NodeInstanceRef }
    ): Promise<ReadFileResponse>;
    saveSubtree(path: WorkdirRelativeJsonPath, content: string): Promise<SaveSubtreeResponse>;
    saveSubtreeAs(content: string, suggestedBaseName: string): Promise<SaveSubtreeAsResponse>;
    log(level: "log" | "info" | "warn" | "error" | "debug", message: string): void;
}

export interface EditorCommand {
    initFromHost(payload: HostInitPayload): Promise<void>;
    applyDocumentSnapshot(snapshot: HostDocumentSnapshot): Promise<void>;
    applyNodeDefs(defs: NodeDef[]): Promise<void>;
    applyHostVars(payload: HostVarsPayload): Promise<void>;
    markSubtreeChanged(): Promise<void>;
    dismissReloadConflict(): Promise<void>;
    selectTree(): Promise<void>;
    selectNode(
        nodeKey: string,
        opts?: {
            force?: boolean;
            clearVariableFocus?: boolean;
            surface?: "node" | "condition";
            conditionIndex?: number;
        }
    ): Promise<void>;
    revealNode(target: NodeInstanceRef): Promise<void>;
    focusVariable(names: string[]): Promise<void>;
    updateTreeMeta(payload: UpdateTreeMetaInput): Promise<void>;
    updateNode(payload: UpdateNodeInput): Promise<void>;
    performDrop(intent: DropIntent): Promise<void>;
    openSearch(mode: "content" | "id"): Promise<void>;
    updateSearch(query: string): Promise<void>;
    nextSearchResult(): Promise<void>;
    prevSearchResult(): Promise<void>;
    copyNode(): Promise<void>;
    pasteNode(): Promise<void>;
    insertNode(): Promise<void>;
    replaceNode(): Promise<void>;
    deleteNode(): Promise<void>;
    undo(): Promise<void>;
    redo(): Promise<void>;
    refreshGraph(opts?: { preserveSelection?: boolean }): Promise<void>;
    saveDocument(): Promise<boolean>;
    attachCondition(entryName: string): Promise<void>;
    /** Remove or move the selected condition item. */
    removeCondition(): Promise<void>;
    moveCondition(direction: "up" | "down"): Promise<void>;
    openConditionFile(target: NodeInstanceRef, index: number): Promise<void>;
    revertDocument(): Promise<void>;
    buildDocument(opts?: { buildScriptDebug?: boolean }): Promise<void>;
    openSubtreePath(path: string, opts?: { openSelection?: NodeInstanceRef }): Promise<void>;
    openSelectedSubtree(target?: NodeInstanceRef): Promise<void>;
    saveSelectedAsSubtree(): Promise<void>;
}
