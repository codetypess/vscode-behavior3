import { DOCUMENT_VERSION, type TreeData } from "./b3type";
import { getFs } from "./b3fs";
import b3path from "./b3path";
import { isDocumentVersionNewer } from "./document-version";
import { parseTreeContent } from "./schema";
import {
    canonicalizeTreeVariables,
    sortCanonicalStringSet,
    stringifyNodeJson,
    stringifyTreeJson,
} from "./serialization-rules";
import { createConditions, createNode, subtreeNeedsMissingIds } from "./tree-model";
import type {
    PersistedConditionData,
    PersistedNodeModel,
    PersistedTreeModel,
    SubtreeSourceCacheEntry,
    WorkdirRelativeJsonPath,
} from "./contracts";
import { parseWorkdirRelativeJsonPath } from "./protocol";

export const cloneJsonValue = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

export const clonePersistedTree = (tree: PersistedTreeModel): PersistedTreeModel =>
    cloneJsonValue(tree);

export const clonePersistedNode = (node: PersistedNodeModel): PersistedNodeModel =>
    cloneJsonValue(node);

export const clonePersistedConditions = (
    conditions: PersistedConditionData[] | undefined
): PersistedConditionData[] | undefined =>
    conditions?.length ? cloneJsonValue(conditions) : undefined;

const normalizeOverridesForPersistence = (
    overrides: TreeData["overrides"] | undefined
): TreeData["overrides"] => {
    const normalized: TreeData["overrides"] = {};
    for (const [key, entry] of Object.entries(overrides ?? {})) {
        if (!entry) {
            continue;
        }
        const args =
            entry.args && Object.keys(entry.args).length > 0
                ? Object.fromEntries(
                      Object.entries(entry.args).filter(([, value]) => value !== undefined)
                  )
                : undefined;
        normalized[key] = {
            desc: typeof entry.desc === "string" ? entry.desc : undefined,
            debug: typeof entry.debug === "boolean" ? entry.debug : undefined,
            disabled: typeof entry.disabled === "boolean" ? entry.disabled : undefined,
            input: entry.input !== undefined ? entry.input.map((value) => value ?? "") : undefined,
            output:
                entry.output !== undefined ? entry.output.map((value) => value ?? "") : undefined,
            args: args && Object.keys(args).length > 0 ? args : undefined,
            conditions: createConditions(entry.conditions),
        };
    }
    return normalized;
};

export const treeDataForPersistence = (data: TreeData, name: string): TreeData => {
    return {
        version:
            data.version !== undefined && isDocumentVersionNewer(data.version)
                ? data.version
                : DOCUMENT_VERSION,
        name,
        desc: data.desc?.trim() || undefined,
        prefix: data.prefix ?? "",
        export: data.export,
        group: sortCanonicalStringSet(data.group ?? []),
        variables: canonicalizeTreeVariables({
            imports: data.variables?.imports ?? [],
            locals: data.variables?.locals ?? [],
        }),
        inheritedVariables: data.inheritedVariables
            ? canonicalizeTreeVariables(data.inheritedVariables)
            : undefined,
        custom: data.custom ?? {},
        root: createNode(data.root),
        overrides: normalizeOverridesForPersistence(data.overrides),
    };
};

export const writeTree = (data: TreeData, name: string): string => {
    return stringifyTreeJson(treeDataForPersistence(data, name));
};

export const serializePersistedNode = (
    node: PersistedNodeModel,
    opts?: { trailingNewline?: boolean }
): string => {
    return stringifyNodeJson(createNode(node), opts);
};

/** Parse tree JSON from editor / postMessage string content. */
export const readTree = (text: string, opts?: { stableIdSeed?: string }): TreeData => {
    return parseTreeContent(text, opts);
};

/** Load tree from disk path. */
export const readTreeFromFile = (path: string): TreeData => {
    const str = getFs().readFileSync(path, "utf-8");
    return parseTreeContent(str, { stableIdSeed: path.replace(/\\/g, "/") });
};

export const parsePersistedTreeContent = (
    content: string,
    filePath?: string
): PersistedTreeModel => {
    const tree = readTree(
        content,
        filePath ? { stableIdSeed: filePath.replace(/\\/g, "/") } : undefined
    );
    if (filePath) {
        tree.name = b3path.basenameWithoutExt(filePath);
    }
    return treeDataForPersistence(tree, tree.name) as PersistedTreeModel;
};

export const serializePersistedTree = (tree: PersistedTreeModel): string => {
    return writeTree(tree as never, tree.name);
};

export const walkPersistedNodes = (
    node: PersistedNodeModel,
    visitor: (node: PersistedNodeModel, parent: PersistedNodeModel | null, depth: number) => void,
    parent: PersistedNodeModel | null = null,
    depth = 0
) => {
    // Condition trees come before children, matching the runtime node order.
    // Their `parent` is the host node even though they are not in `children`.
    visitor(node, parent, depth);
    for (const condition of node.conditions ?? []) {
        walkPersistedNodes(condition.root, visitor, node, depth + 1);
    }
    for (const child of node.children ?? []) {
        walkPersistedNodes(child, visitor, node, depth + 1);
    }
};

export const findPersistedNodeByStableId = (
    root: PersistedNodeModel,
    stableId: string
): PersistedNodeModel | null => {
    let found: PersistedNodeModel | null = null;
    walkPersistedNodes(root, (node) => {
        if (!found && node.uuid === stableId) {
            found = node;
        }
    });
    return found;
};

export const findPersistedNodeById = (
    root: PersistedNodeModel,
    displayId: string
): PersistedNodeModel | null => {
    let found: PersistedNodeModel | null = null;
    walkPersistedNodes(root, (node) => {
        if (!found && node.id === displayId) {
            found = node;
        }
    });
    return found;
};

export const collectReachableSubtreePaths = (
    root: PersistedNodeModel
): WorkdirRelativeJsonPath[] => {
    const paths = new Set<WorkdirRelativeJsonPath>();
    walkPersistedNodes(root, (node) => {
        if (node.path) {
            paths.add(node.path);
        }
    });
    return Array.from(paths);
};

const isValidSubtreeSource = (entry: SubtreeSourceCacheEntry): entry is PersistedTreeModel =>
    Boolean(entry && !("error" in entry));

export const collectReachableSubtreeSourceStableIds = (params: {
    root: PersistedNodeModel;
    subtreeSources: Record<WorkdirRelativeJsonPath, SubtreeSourceCacheEntry>;
}): { stableIds: Set<string>; complete: boolean } => {
    const stableIds = new Set<string>();
    const visitedPaths = new Set<WorkdirRelativeJsonPath>();
    let complete = true;

    const visitSubtreePath = (subtreePath: WorkdirRelativeJsonPath) => {
        if (visitedPaths.has(subtreePath)) {
            return;
        }
        visitedPaths.add(subtreePath);

        const entry = params.subtreeSources[subtreePath];
        if (!isValidSubtreeSource(entry)) {
            complete = false;
            return;
        }

        walkPersistedNodes(entry.root, (node) => {
            stableIds.add(node.uuid);
            if (node.path) {
                visitSubtreePath(node.path);
            }
        });
    };

    walkPersistedNodes(params.root, (node) => {
        if (node.path) {
            visitSubtreePath(node.path);
        }
    });

    return { stableIds, complete };
};

export const pruneStaleSubtreeOverrides = (params: {
    tree: PersistedTreeModel;
    subtreeSources: Record<WorkdirRelativeJsonPath, SubtreeSourceCacheEntry>;
}): boolean => {
    const overrideKeys = Object.keys(params.tree.overrides);
    if (overrideKeys.length === 0) {
        return false;
    }

    const { stableIds, complete } = collectReachableSubtreeSourceStableIds({
        root: params.tree.root,
        subtreeSources: params.subtreeSources,
    });
    if (!complete) {
        return false;
    }

    let changed = false;
    for (const key of overrideKeys) {
        if (stableIds.has(key)) {
            continue;
        }
        delete params.tree.overrides[key];
        changed = true;
    }

    return changed;
};

export const collectTransitivePaths = async (
    seedPaths: Iterable<string>,
    expand: (path: string) => Promise<Iterable<string> | null | undefined>
): Promise<string[]> => {
    // Breadth-first order keeps declarations close to the order users see in tree metadata.
    const ordered: string[] = [];
    const seen = new Set<string>();
    const queue = Array.from(seedPaths);

    while (queue.length > 0) {
        const currentPath = queue.shift();
        if (!currentPath || seen.has(currentPath)) {
            continue;
        }

        seen.add(currentPath);
        ordered.push(currentPath);

        const children = await expand(currentPath);
        if (!children) {
            continue;
        }

        for (const childPath of children) {
            if (childPath && !seen.has(childPath)) {
                queue.push(childPath);
            }
        }
    }

    return ordered;
};

export const applyMainTreeDisplayIds = (
    root: PersistedNodeModel,
    idsByStableId: Record<string, string>
) => {
    walkPersistedNodes(root, (node) => {
        const nextId = idsByStableId[node.uuid];
        if (nextId) {
            node.id = nextId;
        }
    });
};

export const needsLegacyTreeWriteback = (content: string): boolean => {
    try {
        const parsed = JSON.parse(content) as {
            version?: unknown;
            root?: unknown;
            $override?: unknown;
            import?: unknown;
            vars?: unknown;
        };
        // Legacy files may need a writeback to add metadata, UUIDs, and migrate old root-level fields.
        return (
            parsed.version === undefined ||
            subtreeNeedsMissingIds(parsed.root) ||
            parsed.$override !== undefined ||
            parsed.import !== undefined ||
            parsed.vars !== undefined
        );
    } catch {
        return false;
    }
};

export const loadSubtreeSourceCache = async (params: {
    root: PersistedNodeModel;
    readContent: (path: WorkdirRelativeJsonPath) => Promise<string | null>;
    onTreeLoaded?: (entry: {
        path: WorkdirRelativeJsonPath;
        tree: PersistedTreeModel;
        content: string;
        needsWriteback: boolean;
    }) => void | Promise<void>;
}): Promise<Record<WorkdirRelativeJsonPath, SubtreeSourceCacheEntry>> => {
    const cache: Record<WorkdirRelativeJsonPath, SubtreeSourceCacheEntry> = {};
    const visited = new Set<WorkdirRelativeJsonPath>();

    const loadPath = async (path: string) => {
        const normalizedPath = parseWorkdirRelativeJsonPath(path);
        if (!normalizedPath) {
            return;
        }
        if (visited.has(normalizedPath)) {
            return;
        }
        // Subtree graphs may be cyclic; materialization reports cycles after sources are cached once.
        visited.add(normalizedPath);

        const content = await params.readContent(normalizedPath);
        if (content === null) {
            // Null means the file is missing; invalid JSON is represented by an error object below.
            cache[normalizedPath] = null;
            return;
        }

        try {
            const needsWriteback = needsLegacyTreeWriteback(content);
            const tree = parsePersistedTreeContent(content, normalizedPath);
            cache[normalizedPath] = tree;

            // Callers can stage normalized subtree content after parsing without rewalking the graph.
            await params.onTreeLoaded?.({
                path: normalizedPath,
                tree,
                content,
                needsWriteback,
            });

            for (const childPath of collectReachableSubtreePaths(tree.root)) {
                await loadPath(childPath);
            }
        } catch {
            cache[normalizedPath] = {
                error: "invalid-subtree",
            };
        }
    };

    for (const path of collectReachableSubtreePaths(params.root)) {
        await loadPath(path);
    }

    return cache;
};
