import {
    ABORT_MODES,
    copyConditionVariables,
    DEFAULT_ABORT_MODE,
    DOCUMENT_VERSION,
    type ConditionData,
    type DocumentVersion,
    type NodeData,
    type TreeData,
    type VarDecl,
    type WorkspaceModel,
} from "./b3type";
import type { NodeDef } from "./b3type";
import { isPositiveIntegerVersion } from "./document-version";
import { generateDeterministicUuid, generateUuid } from "./stable-id";
import { isAbortMode } from "./condition-branch";
import { normalizeCustomFieldDefs } from "./custom-fields";
import { logger } from "./logger";
import { parseWorkdirRelativeJsonPath } from "./protocol";

const NODE_DEF_TYPES = new Set<NodeDef["type"]>(["Action", "Decorator", "Condition", "Composite"]);
const NODE_STATUS_VALUES = new Set<NonNullable<NonNullable<NodeDef["status"]>[number]>>([
    "success",
    "failure",
    "running",
    "!success",
    "!failure",
    "|success",
    "|failure",
    "|running",
    "&success",
    "&failure",
]);
const NODE_ARG_TYPE_PATTERN = /^(bool|boolean|int|float|string|json|expr|code)(\[\])?(\?)?$/;
const CHILDREN_ARITIES = new Set<NonNullable<NodeDef["children"]>>([-1, 0, 1, 2, 3]);

type PlainRecord = Record<string, unknown>;
type NodeSlotEntry = Exclude<NonNullable<NodeDef["input"]>[number], undefined>;
type StructuredNodeSlotEntry = Exclude<NodeSlotEntry, string>;

const isPlainRecord = (value: unknown): value is PlainRecord => {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
};

const expectPlainRecord = (value: unknown, label: string): PlainRecord => {
    if (!isPlainRecord(value)) {
        throw new Error(`${label} must be an object`);
    }
    return value;
};

const asOptionalString = (value: unknown): string | undefined => {
    return typeof value === "string" ? value : undefined;
};

const asOptionalNonEmptyString = (value: unknown, label: string): string | undefined => {
    if (value === undefined) {
        return undefined;
    }
    return asRequiredString(value, label);
};

const asRequiredString = (value: unknown, label: string): string => {
    if (typeof value !== "string" || !value.trim()) {
        throw new Error(`${label} must be a non-empty string`);
    }
    return value;
};

const normalizeTreeVersion = (value: unknown): DocumentVersion => {
    if (value === undefined) {
        return DOCUMENT_VERSION;
    }
    if (isPositiveIntegerVersion(value)) {
        return value;
    }
    if (typeof value === "string" && value.trim()) {
        return value;
    }
    throw new Error("tree file version must be a positive integer or non-empty string");
};

const asStringArray = (value: unknown, label: string): string[] => {
    if (value === undefined) {
        return [];
    }
    if (!Array.isArray(value)) {
        throw new Error(`${label} must be an array`);
    }
    return value.map((entry, index) => {
        if (typeof entry !== "string") {
            throw new Error(`${label}[${index}] must be a string`);
        }
        return entry;
    });
};

const normalizeNodeLabel = (label: string, record: PlainRecord): string => {
    const rawNodeName = record.name;
    if (typeof rawNodeName !== "string" || !rawNodeName.trim()) {
        return label;
    }
    return `${label}(${rawNodeName.trim()})`;
};

const normalizeNodeSlotEntry = (value: unknown, label: string): NodeSlotEntry => {
    if (typeof value === "string") {
        return asRequiredString(value, label);
    }

    const record = expectPlainRecord(value, label);
    return {
        name: asRequiredString(record.name, `${label}.name`),
        checker: asOptionalNonEmptyString(record.checker, `${label}.checker`),
        visible: asOptionalNonEmptyString(record.visible, `${label}.visible`),
    } as StructuredNodeSlotEntry;
};

const normalizeNodeSlots = <T extends NodeDef["input"] | NodeDef["output"]>(
    value: unknown,
    label: string
): T | undefined => {
    if (value === undefined) {
        return undefined;
    }
    if (!Array.isArray(value)) {
        throw new Error(`${label} must be an array`);
    }

    const slots = value.map((entry, index) => normalizeNodeSlotEntry(entry, `${label}[${index}]`));
    return slots.length > 0 ? (slots as T) : undefined;
};

const asWorkdirRelativeJsonPathArray = (value: unknown, label: string): string[] => {
    const entries = asStringArray(value, label);
    return entries.map((entry, index) => {
        const normalized = parseWorkdirRelativeJsonPath(entry);
        if (!normalized) {
            throw new Error(`${label}[${index}] must be a workdir-relative .json path`);
        }
        return normalized;
    });
};

const asVarDeclArray = (value: unknown, label: string): VarDecl[] => {
    if (value === undefined) {
        return [];
    }
    if (!Array.isArray(value)) {
        throw new Error(`${label} must be an array`);
    }

    return value.map((entry, index) => {
        const record = expectPlainRecord(entry, `${label}[${index}]`);
        return {
            name: asRequiredString(record.name, `${label}[${index}].name`),
            desc: asOptionalString(record.desc) ?? "",
        };
    });
};

const normalizeNodeArgType = (value: string): string => {
    const normalized = value.replace(/^code/, "expr").replace(/^boolean/, "bool");
    if (!NODE_ARG_TYPE_PATTERN.test(value)) {
        throw new Error(`unsupported node arg type: ${value}`);
    }
    return normalized;
};

const normalizeNodeArgOptions = (
    value: unknown,
    label: string
): NonNullable<NonNullable<NodeDef["args"]>[number]["options"]> | undefined => {
    if (value === undefined) {
        return undefined;
    }
    if (!Array.isArray(value)) {
        throw new Error(`${label} must be an array`);
    }
    if (value.length === 0) {
        return [];
    }

    const first = value[0];
    if (isPlainRecord(first) && !("source" in first)) {
        // Legacy node configs stored one flat option list; normalize to the current source bucket shape.
        return [
            {
                source: value.map((entry, index) => {
                    const option = expectPlainRecord(entry, `${label}[${index}]`);
                    return {
                        name: asRequiredString(option.name, `${label}[${index}].name`),
                        value: option.value,
                    };
                }),
            },
        ];
    }

    return value.map((entry, index) => {
        const option = expectPlainRecord(entry, `${label}[${index}]`);
        const source = option.source;
        if (!Array.isArray(source)) {
            throw new Error(`${label}[${index}].source must be an array`);
        }

        const match = option.match;
        const normalizedMatch: Record<string, unknown[]> | undefined = match
            ? Object.fromEntries(
                  Object.entries(expectPlainRecord(match, `${label}[${index}].match`)).map(
                      ([key, matchValue]) => {
                          if (!Array.isArray(matchValue)) {
                              throw new Error(`${label}[${index}].match.${key} must be an array`);
                          }
                          return [key, [...matchValue]];
                      }
                  )
              )
            : undefined;

        return {
            match: normalizedMatch,
            source: source.map((sourceEntry, sourceIndex) => {
                const sourceRecord = expectPlainRecord(
                    sourceEntry,
                    `${label}[${index}].source[${sourceIndex}]`
                );
                return {
                    name: asRequiredString(
                        sourceRecord.name,
                        `${label}[${index}].source[${sourceIndex}].name`
                    ),
                    value: sourceRecord.value,
                };
            }),
        };
    });
};

const normalizeNodeArgs = (value: unknown, label: string): NodeDef["args"] | undefined => {
    if (value === undefined) {
        return undefined;
    }
    if (!Array.isArray(value)) {
        throw new Error(`${label} must be an array`);
    }

    return value.map((entry, index) => {
        const record = expectPlainRecord(entry, `${label}[${index}]`);
        const type = normalizeNodeArgType(
            asRequiredString(record.type, `${label}[${index}].type`)
        ) as NonNullable<NonNullable<NodeDef["args"]>[number]>["type"];

        return {
            name: asRequiredString(record.name, `${label}[${index}].name`),
            type,
            desc: asOptionalString(record.desc) ?? "",
            oneof: asOptionalString(record.oneof),
            default: record.default,
            options: normalizeNodeArgOptions(record.options, `${label}[${index}].options`),
            checker: asOptionalNonEmptyString(record.checker, `${label}[${index}].checker`),
            visible: asOptionalNonEmptyString(record.visible, `${label}[${index}].visible`),
        };
    });
};

const normalizeNodeDef = (value: unknown, label: string): NodeDef => {
    const record = expectPlainRecord(value, label);
    const nodeLabel = normalizeNodeLabel(label, record);
    const name = asRequiredString(record.name, `${nodeLabel}.name`);
    const type = asRequiredString(record.type, `${nodeLabel}.type`) as NodeDef["type"];
    if (!NODE_DEF_TYPES.has(type)) {
        throw new Error(
            `${nodeLabel}.type must be one of ${Array.from(NODE_DEF_TYPES).join(", ")}`
        );
    }

    const groupValue = record.group;
    // behavior3 requires `group`; a node config without one has no groups.
    const group =
        groupValue === undefined
            ? []
            : Array.isArray(groupValue)
              ? groupValue.map((entry, index) =>
                    asRequiredString(entry, `${nodeLabel}.group[${index}]`)
                )
              : [asRequiredString(groupValue, `${nodeLabel}.group`)];

    const childrenValue = record.children;
    if (childrenValue !== undefined && !CHILDREN_ARITIES.has(childrenValue as never)) {
        throw new Error(`${nodeLabel}.children must be one of -1, 0, 1, 2, 3`);
    }

    const statusValue = record.status;
    const status =
        statusValue === undefined
            ? undefined
            : asStringArray(statusValue, `${nodeLabel}.status`).map((entry) => {
                  if (!NODE_STATUS_VALUES.has(entry as never)) {
                      throw new Error(`${nodeLabel}.status contains unsupported value: ${entry}`);
                  }
                  return entry as NonNullable<NodeDef["status"]>[number];
              });

    return {
        name,
        type,
        desc: asOptionalString(record.desc) ?? "",
        input: normalizeNodeSlots<NodeDef["input"]>(record.input, `${nodeLabel}.input`),
        output: normalizeNodeSlots<NodeDef["output"]>(record.output, `${nodeLabel}.output`),
        args: normalizeNodeArgs(record.args, `${nodeLabel}.args`),
        doc: asOptionalString(record.doc),
        icon: asOptionalString(record.icon),
        color: asOptionalString(record.color),
        group,
        status,
        children: childrenValue as NodeDef["children"],
        preemptive: record.preemptive === true ? true : undefined,
        deferred: record.deferred === true ? true : undefined,
    };
};

const normalizeConditions = (
    value: unknown,
    label: string,
    stableIdSeed?: string
): ConditionData<NodeData>[] | undefined => {
    if (value === undefined) {
        return undefined;
    }
    if (!Array.isArray(value)) {
        throw new Error(`${label} must be an array`);
    }

    const conditions = value.map((entry, index): ConditionData<NodeData> => {
        const itemLabel = `${label}[${index}]`;
        const record = expectPlainRecord(entry, itemLabel);
        const abort = record.abort ?? DEFAULT_ABORT_MODE;
        if (!isAbortMode(abort)) {
            throw new Error(`${itemLabel}.abort must be one of ${ABORT_MODES.join(", ")}`);
        }
        if (record.root === undefined) {
            throw new Error(`${itemLabel}.root is required`);
        }

        const custom = normalizeCustomRecord(record.custom, `${itemLabel}.custom`);
        const variables =
            record.variables === undefined
                ? undefined
                : expectPlainRecord(record.variables, `${itemLabel}.variables`);
        return {
            abort,
            desc: asOptionalString(record.desc) || undefined,
            custom: Object.keys(custom).length > 0 ? custom : undefined,
            variables: copyConditionVariables(
                variables && {
                    imports: asWorkdirRelativeJsonPathArray(
                        variables.imports,
                        `${itemLabel}.variables.imports`
                    ),
                    locals: asVarDeclArray(variables.locals, `${itemLabel}.variables.locals`),
                }
            ),
            root: normalizeNodeData(record.root, `${itemLabel}.root`, stableIdSeed),
        };
    });
    return conditions.length > 0 ? conditions : undefined;
};

const normalizeOverrideMap = (value: unknown, label: string): TreeData["overrides"] => {
    if (value === undefined) {
        return {};
    }

    const record = expectPlainRecord(value, label);
    const normalized: TreeData["overrides"] = {};

    for (const [key, entry] of Object.entries(record)) {
        const patch = expectPlainRecord(entry, `${label}.${key}`);
        const argsValue = patch.args;
        if (argsValue !== undefined && !isPlainRecord(argsValue)) {
            throw new Error(`${label}.${key}.args must be an object`);
        }

        normalized[key] = {
            desc: asOptionalString(patch.desc),
            input:
                patch.input === undefined
                    ? undefined
                    : asStringArray(patch.input, `${label}.${key}.input`),
            output:
                patch.output === undefined
                    ? undefined
                    : asStringArray(patch.output, `${label}.${key}.output`),
            args: argsValue ? { ...argsValue } : undefined,
            debug: typeof patch.debug === "boolean" ? patch.debug : undefined,
            disabled: typeof patch.disabled === "boolean" ? patch.disabled : undefined,
            conditions: normalizeConditions(patch.conditions, `${label}.${key}.conditions`),
        };
    }

    return normalized;
};

const normalizeCustomRecord = (value: unknown, label: string): TreeData["custom"] => {
    if (value === undefined) {
        return {};
    }

    const record = expectPlainRecord(value, label);
    const normalized: TreeData["custom"] = {};
    for (const [key, entry] of Object.entries(record)) {
        if (typeof entry === "string" || typeof entry === "number" || typeof entry === "boolean") {
            normalized[key] = entry;
            continue;
        }
        if (entry && typeof entry === "object") {
            normalized[key] = entry;
            continue;
        }
        throw new Error(`${label}.${key} must be a string, number, boolean, or object`);
    }
    return normalized;
};

const normalizeStableUuid = (record: PlainRecord, label: string, stableIdSeed?: string): string => {
    if (typeof record.uuid === "string" && record.uuid) {
        return record.uuid;
    }
    if (typeof record.$id === "string" && record.$id) {
        // Older tree files used $id; keep it as the stable uuid during migration.
        return record.$id;
    }
    if (stableIdSeed) {
        return generateDeterministicUuid(`${stableIdSeed}:${label}`);
    }
    return generateUuid();
};

const normalizeNodeData = (value: unknown, label: string, stableIdSeed?: string): NodeData => {
    const record = expectPlainRecord(value, label);
    const argsValue = record.args;
    if (argsValue !== undefined && !isPlainRecord(argsValue)) {
        throw new Error(`${label}.args must be an object`);
    }

    const childrenValue = record.children;
    if (childrenValue !== undefined && !Array.isArray(childrenValue)) {
        throw new Error(`${label}.children must be an array`);
    }

    return {
        uuid: normalizeStableUuid(record, label, stableIdSeed),
        id: record.id === undefined ? "" : String(record.id),
        name: asRequiredString(record.name, `${label}.name`),
        desc: asOptionalString(record.desc),
        args: argsValue ? { ...argsValue } : undefined,
        input: (() => {
            const input = asStringArray(record.input, `${label}.input`);
            return input.length > 0 ? input : undefined;
        })(),
        output: (() => {
            const output = asStringArray(record.output, `${label}.output`);
            return output.length > 0 ? output : undefined;
        })(),
        children:
            childrenValue?.map((child, index) =>
                normalizeNodeData(child, `${label}.children[${index}]`, stableIdSeed)
            ) ?? [],
        debug: typeof record.debug === "boolean" ? record.debug : undefined,
        disabled: typeof record.disabled === "boolean" ? record.disabled : undefined,
        path: (() => {
            if (record.path === undefined || record.path === "") {
                return undefined;
            }
            const normalized = parseWorkdirRelativeJsonPath(record.path);
            if (!normalized) {
                throw new Error(`${label}.path must be a workdir-relative .json path`);
            }
            return normalized;
        })(),
        $status:
            typeof record.$status === "number" && Number.isFinite(record.$status)
                ? record.$status
                : undefined,
        conditions: normalizeConditions(record.conditions, `${label}.conditions`, stableIdSeed),
    };
};

export const normalizeNodeDefCollection = (value: unknown): NodeDef[] => {
    const nodes = Array.isArray(value)
        ? value
        : expectPlainRecord(value, "node definition file").nodes;

    if (!Array.isArray(nodes)) {
        throw new Error("node definition file must be an array or an object with a nodes array");
    }

    return nodes.map((entry, index) => normalizeNodeDef(entry, `nodes[${index}]`));
};

export const parseNodeDefsContent = (content: string): NodeDef[] => {
    return normalizeNodeDefCollection(JSON.parse(content) as unknown);
};

export const normalizeWorkspaceModel = (value: unknown): WorkspaceModel => {
    const record = expectPlainRecord(value, "workspace file");
    const settingsValue = record.settings;
    if (settingsValue !== undefined && !isPlainRecord(settingsValue)) {
        throw new Error("workspace file settings must be an object");
    }

    const settingsRecord = (settingsValue ?? {}) as PlainRecord;
    const nodeColorsValue = settingsRecord.nodeColors;
    if (nodeColorsValue !== undefined && !isPlainRecord(nodeColorsValue)) {
        throw new Error("workspace settings.nodeColors must be an object");
    }

    let customFields: WorkspaceModel["settings"]["customFields"];
    if (settingsRecord.customFields !== undefined) {
        // A bad field declaration should not take the other workspace settings down with it.
        try {
            customFields = normalizeCustomFieldDefs(
                settingsRecord.customFields,
                "workspace settings.customFields"
            );
        } catch (error) {
            logger.error("[behavior3] ignored invalid workspace settings.customFields:", error);
        }
    }

    return {
        settings: {
            allowNewFunction:
                typeof settingsRecord.allowNewFunction === "boolean"
                    ? settingsRecord.allowNewFunction
                    : undefined,
            checkExpr:
                typeof settingsRecord.checkExpr === "boolean"
                    ? settingsRecord.checkExpr
                    : undefined,
            buildScript: asOptionalString(settingsRecord.buildScript),
            checkScripts:
                settingsRecord.checkScripts === undefined
                    ? undefined
                    : Array.isArray(settingsRecord.checkScripts)
                      ? settingsRecord.checkScripts.map((entry, index) =>
                            asRequiredString(entry, `workspace settings.checkScripts[${index}]`)
                        )
                      : (() => {
                            throw new Error("workspace settings.checkScripts must be an array");
                        })(),
            nodeColors: nodeColorsValue
                ? Object.fromEntries(
                      Object.entries(nodeColorsValue).map(([key, color]) => {
                          if (typeof color !== "string") {
                              throw new Error(
                                  `workspace settings.nodeColors.${key} must be a string`
                              );
                          }
                          return [key, color];
                      })
                  )
                : undefined,
            customFields,
            strictGroup:
                typeof settingsRecord.strictGroup === "boolean"
                    ? settingsRecord.strictGroup
                    : undefined,
        },
    };
};

export const parseWorkspaceModelContent = (content: string): WorkspaceModel => {
    return normalizeWorkspaceModel(JSON.parse(content) as unknown);
};

export const normalizeTreeData = (value: unknown, opts?: { stableIdSeed?: string }): TreeData => {
    const record = expectPlainRecord(value, "tree file");
    // Accept legacy top-level $override/import/vars while writing back the normalized shape.
    const overridesValue = record.overrides === undefined ? record.$override : record.overrides;
    const variablesValue = record.variables;
    const variablesRecord =
        variablesValue === undefined
            ? undefined
            : expectPlainRecord(variablesValue, "tree file variables");
    const inheritedRecord =
        record.inheritedVariables === undefined
            ? undefined
            : expectPlainRecord(record.inheritedVariables, "tree file inheritedVariables");

    return {
        version: normalizeTreeVersion(record.version),
        name: asRequiredString(record.name, "tree file name"),
        prefix: asOptionalString(record.prefix) ?? "",
        desc: asOptionalString(record.desc),
        export: typeof record.export === "boolean" ? record.export : undefined,
        group: asStringArray(record.group, "tree file group"),
        variables: {
            imports: asWorkdirRelativeJsonPathArray(
                variablesRecord?.imports ?? record.import,
                variablesRecord ? "tree file variables.imports" : "tree file import"
            ),
            locals: asVarDeclArray(
                variablesRecord?.locals ?? record.vars,
                variablesRecord ? "tree file variables.locals" : "tree file vars"
            ),
        },
        inheritedVariables: inheritedRecord && {
            imports: asWorkdirRelativeJsonPathArray(
                inheritedRecord.imports,
                "tree file inheritedVariables.imports"
            ),
            locals: asVarDeclArray(inheritedRecord.locals, "tree file inheritedVariables.locals"),
        },
        custom: normalizeCustomRecord(record.custom, "tree file custom"),
        root: normalizeNodeData(record.root, "tree file root", opts?.stableIdSeed),
        overrides: normalizeOverrideMap(overridesValue, "tree file overrides"),
    };
};

export const parseTreeContent = (content: string, opts?: { stableIdSeed?: string }): TreeData => {
    return normalizeTreeData(JSON.parse(content) as unknown, opts);
};
