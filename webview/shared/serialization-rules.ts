import type { TreeVariables, VarDecl } from "./b3type";
import { compareCodePoint, stringifyJson, type JsonOrderRule } from "./json";

export const VAR_DECL_JSON_ORDER_RULE: JsonOrderRule = {
    keys: ["name", "desc"],
};

export const VARIABLES_JSON_ORDER_RULE: JsonOrderRule = {
    keys: ["imports", "locals"],
    properties: {
        locals: {
            items: VAR_DECL_JSON_ORDER_RULE,
        },
    },
};

const mutableConditionOrderRule: {
    keys: readonly string[];
    properties: Record<string, JsonOrderRule>;
} = {
    keys: ["abort", "desc", "variables", "custom", "root"],
    properties: {
        variables: VARIABLES_JSON_ORDER_RULE,
    },
};

const mutableNodeOrderRule: {
    keys: readonly string[];
    properties: Record<string, JsonOrderRule>;
} = {
    keys: [
        "id",
        "name",
        "desc",
        "uuid",
        "path",
        "debug",
        "disabled",
        "input",
        "output",
        "args",
        "conditions",
        "children",
    ],
    properties: {
        conditions: {
            items: mutableConditionOrderRule,
        },
    },
};

mutableConditionOrderRule.properties.root = mutableNodeOrderRule;
mutableNodeOrderRule.properties.children = {
    items: mutableNodeOrderRule,
};

export const CONDITION_JSON_ORDER_RULE: JsonOrderRule = mutableConditionOrderRule;
export const NODE_JSON_ORDER_RULE: JsonOrderRule = mutableNodeOrderRule;

export const OVERRIDE_ENTRY_JSON_ORDER_RULE: JsonOrderRule = {
    keys: ["desc", "debug", "disabled", "input", "output", "args", "conditions"],
    properties: {
        conditions: {
            items: CONDITION_JSON_ORDER_RULE,
        },
    },
};

export const TREE_JSON_ORDER_RULE: JsonOrderRule = {
    keys: [
        "version",
        "name",
        "desc",
        "prefix",
        "export",
        "group",
        "variables",
        "inheritedVariables",
        "custom",
        "root",
        "overrides",
    ],
    properties: {
        variables: VARIABLES_JSON_ORDER_RULE,
        inheritedVariables: VARIABLES_JSON_ORDER_RULE,
        root: NODE_JSON_ORDER_RULE,
        overrides: {
            additionalProperties: OVERRIDE_ENTRY_JSON_ORDER_RULE,
        },
    },
};

const OPTION_ITEM_JSON_ORDER_RULE: JsonOrderRule = {
    keys: ["name", "value"],
};

const NODE_SLOT_JSON_ORDER_RULE: JsonOrderRule = {
    keys: ["name", "visible", "checker"],
};

const NODE_ARG_OPTION_BUCKET_JSON_ORDER_RULE: JsonOrderRule = {
    keys: ["match", "source", "name", "value"],
    properties: {
        source: {
            items: OPTION_ITEM_JSON_ORDER_RULE,
        },
    },
};

const NODE_ARG_JSON_ORDER_RULE: JsonOrderRule = {
    keys: ["name", "type", "desc", "default", "oneof", "visible", "checker", "options"],
    properties: {
        options: {
            items: NODE_ARG_OPTION_BUCKET_JSON_ORDER_RULE,
        },
    },
};

export const NODE_DEF_JSON_ORDER_RULE: JsonOrderRule = {
    keys: [
        "name",
        "type",
        "group",
        "children",
        "status",
        "preemptive",
        "deferred",
        "desc",
        "input",
        "output",
        "args",
        "doc",
        "icon",
        "color",
    ],
    properties: {
        input: {
            items: NODE_SLOT_JSON_ORDER_RULE,
        },
        output: {
            items: NODE_SLOT_JSON_ORDER_RULE,
        },
        args: {
            items: NODE_ARG_JSON_ORDER_RULE,
        },
    },
};

export const NODE_DEFS_JSON_ORDER_RULE: JsonOrderRule = {
    keys: ["$schema", "nodes"],
    items: NODE_DEF_JSON_ORDER_RULE,
    properties: {
        nodes: {
            items: NODE_DEF_JSON_ORDER_RULE,
        },
    },
};

const CUSTOM_FIELD_DEF_JSON_ORDER_RULE: JsonOrderRule = {
    keys: ["key", "desc", "type", "options", "default", "required", "editable", "when", "script"],
    properties: {
        options: {
            items: OPTION_ITEM_JSON_ORDER_RULE,
        },
    },
};

export const WORKSPACE_JSON_ORDER_RULE: JsonOrderRule = {
    keys: ["$schema", "settings", "files"],
    properties: {
        settings: {
            keys: [
                "checkExpr",
                "allowNewFunction",
                "strictGroup",
                "buildScript",
                "checkScripts",
                "nodeColors",
                "customFields",
            ],
            properties: {
                customFields: {
                    keys: ["tree", "condition"],
                    properties: {
                        tree: {
                            items: CUSTOM_FIELD_DEF_JSON_ORDER_RULE,
                        },
                        condition: {
                            items: CUSTOM_FIELD_DEF_JSON_ORDER_RULE,
                        },
                    },
                },
            },
        },
    },
};

export const sortCanonicalStringSet = <T extends string>(entries: readonly T[]): T[] =>
    Array.from(new Set(entries)).sort(compareCodePoint);

export const sortCanonicalVarDecls = <T extends VarDecl>(entries: readonly T[]): T[] =>
    entries
        .map((entry) => ({ ...entry }))
        .sort(
            (left, right) =>
                compareCodePoint(left.name, right.name) ||
                compareCodePoint(left.desc ?? "", right.desc ?? "")
        );

export const canonicalizeTreeVariables = <T extends TreeVariables>(variables: T): T => ({
    ...variables,
    imports: sortCanonicalStringSet(variables.imports ?? []),
    locals: sortCanonicalVarDecls(variables.locals ?? []),
});

const canonicalizeNodeConditionVariablesInPlace = (node: unknown): void => {
    if (!node || typeof node !== "object") {
        return;
    }
    const candidate = node as {
        conditions?: Array<{ variables?: TreeVariables; root?: unknown }>;
        children?: unknown[];
    };
    if (Array.isArray(candidate.conditions)) {
        for (const condition of candidate.conditions) {
            if (!condition || typeof condition !== "object") {
                continue;
            }
            if (condition.variables && typeof condition.variables === "object") {
                const imports = Array.isArray(condition.variables.imports)
                    ? sortCanonicalStringSet(condition.variables.imports)
                    : [];
                const locals = Array.isArray(condition.variables.locals)
                    ? sortCanonicalVarDecls(condition.variables.locals)
                    : [];
                if (imports.length > 0 || locals.length > 0) {
                    condition.variables = { imports, locals };
                } else {
                    delete condition.variables;
                }
            }
            canonicalizeNodeConditionVariablesInPlace(condition.root);
        }
    }
    if (Array.isArray(candidate.children)) {
        for (const child of candidate.children) {
            canonicalizeNodeConditionVariablesInPlace(child);
        }
    }
};

/**
 * Sorts set-like arrays (`group`, `variables`, `conditions[].variables`) on a built tree
 * only when those fields already exist, so custom build scripts that drop fields keep working.
 */
export const canonicalizeBuiltTreeArrays = (tree: unknown): void => {
    if (!tree || typeof tree !== "object") {
        return;
    }
    const candidate = tree as {
        group?: unknown;
        variables?: { imports?: unknown; locals?: unknown };
        root?: unknown;
    };
    if (Array.isArray(candidate.group)) {
        candidate.group = sortCanonicalStringSet(
            candidate.group.filter((entry): entry is string => typeof entry === "string")
        );
    }
    if (candidate.variables && typeof candidate.variables === "object") {
        if (Array.isArray(candidate.variables.imports)) {
            candidate.variables.imports = sortCanonicalStringSet(
                candidate.variables.imports.filter(
                    (entry): entry is string => typeof entry === "string"
                )
            );
        }
        if (Array.isArray(candidate.variables.locals)) {
            candidate.variables.locals = sortCanonicalVarDecls(
                candidate.variables.locals.filter(
                    (entry): entry is VarDecl =>
                        Boolean(entry) &&
                        typeof entry === "object" &&
                        typeof (entry as Partial<VarDecl>).name === "string"
                )
            );
        }
    }
    canonicalizeNodeConditionVariablesInPlace(candidate.root);
};

export const stringifyTreeJson = (
    tree: unknown,
    opts?: { indent?: number; trailingNewline?: boolean }
): string =>
    stringifyJson(tree, {
        indent: opts?.indent ?? 2,
        orderRule: TREE_JSON_ORDER_RULE,
        trailingNewline: opts?.trailingNewline,
    });

export const stringifyNodeJson = (
    node: unknown,
    opts?: { indent?: number; trailingNewline?: boolean }
): string =>
    stringifyJson(node, {
        indent: opts?.indent ?? 2,
        orderRule: NODE_JSON_ORDER_RULE,
        trailingNewline: opts?.trailingNewline,
    });

export const stringifyNodeDefsJson = (
    defs: unknown,
    opts?: { indent?: number; trailingNewline?: boolean }
): string =>
    stringifyJson(defs, {
        indent: opts?.indent ?? 2,
        orderRule: NODE_DEFS_JSON_ORDER_RULE,
        trailingNewline: opts?.trailingNewline,
    });

export const stringifyWorkspaceJson = (
    workspace: unknown,
    opts?: { indent?: number; trailingNewline?: boolean }
): string =>
    stringifyJson(workspace, {
        indent: opts?.indent ?? 2,
        orderRule: WORKSPACE_JSON_ORDER_RULE,
        trailingNewline: opts?.trailingNewline,
    });
