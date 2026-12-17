import * as assert from "node:assert/strict";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { buildBehaviorProject } from "../../src/build/build-cli";
import { DOCUMENT_VERSION } from "../../webview/shared/b3type";
import type { PersistedTreeModel, WorkdirRelativeJsonPath } from "../../webview/shared/contracts";
import {
    compareDocumentVersion,
    isDocumentVersionNewer,
    reduceDocumentMutation,
} from "../../webview/shared/document";
import { compareCodePoint, stringifyJson } from "../../webview/shared/json";
import {
    stringifyNodeDefsJson,
    stringifyNodeJson,
    stringifyWorkspaceJson,
} from "../../webview/shared/serialization-rules";
import { parsePersistedTreeContent, serializePersistedTree } from "../../webview/shared/tree";
import type { SharedTestCase } from "../shared-test-types";

type JsonSchema = {
    $defs?: Record<string, JsonSchema>;
    $ref?: string;
    type?: string | string[];
    enum?: unknown[];
    const?: unknown;
    pattern?: string;
    minimum?: number;
    minLength?: number;
    minItems?: number;
    maxItems?: number;
    uniqueItems?: boolean;
    minProperties?: number;
    required?: string[];
    properties?: Record<string, JsonSchema>;
    additionalProperties?: boolean | JsonSchema;
    items?: JsonSchema;
    allOf?: JsonSchema[];
    anyOf?: JsonSchema[];
    oneOf?: JsonSchema[];
    not?: JsonSchema;
    if?: JsonSchema;
    then?: JsonSchema;
    else?: JsonSchema;
};

const jsonTypeOf = (value: unknown): string => {
    if (value === null) {
        return "null";
    }
    if (Array.isArray(value)) {
        return "array";
    }
    return typeof value;
};

const matchesJsonType = (value: unknown, expected: string): boolean => {
    if (expected === "integer") {
        return typeof value === "number" && Number.isInteger(value);
    }
    if (expected === "number") {
        return typeof value === "number" && Number.isFinite(value);
    }
    return jsonTypeOf(value) === expected;
};

const resolveLocalRef = (root: JsonSchema, ref: string): JsonSchema => {
    assert.ok(ref.startsWith("#/"), `unsupported external ref in schema test: ${ref}`);
    let current: unknown = root;
    for (const part of ref.slice(2).split("/")) {
        const key = part.replace(/~1/g, "/").replace(/~0/g, "~");
        assert.ok(
            current && typeof current === "object" && key in (current as Record<string, unknown>),
            `unresolved schema ref: ${ref}`
        );
        current = (current as Record<string, unknown>)[key];
    }
    return current as JsonSchema;
};

const validateAgainstSchema = (
    value: unknown,
    schema: JsonSchema,
    root: JsonSchema = schema,
    instancePath = "$"
): string[] => {
    const errors: string[] = [];
    const active = schema.$ref ? resolveLocalRef(root, schema.$ref) : schema;

    if (active.type !== undefined) {
        const expectedTypes = Array.isArray(active.type) ? active.type : [active.type];
        if (!expectedTypes.some((type) => matchesJsonType(value, type))) {
            errors.push(
                `${instancePath}: expected type ${expectedTypes.join("|")}, got ${jsonTypeOf(value)}`
            );
            return errors;
        }
    }

    if (active.const !== undefined && JSON.stringify(value) !== JSON.stringify(active.const)) {
        errors.push(`${instancePath}: expected const ${JSON.stringify(active.const)}`);
    }

    if (
        active.enum !== undefined &&
        !active.enum.some((entry) => JSON.stringify(entry) === JSON.stringify(value))
    ) {
        errors.push(`${instancePath}: value ${JSON.stringify(value)} is not in enum`);
    }

    if (typeof value === "number") {
        if (active.minimum !== undefined && value < active.minimum) {
            errors.push(`${instancePath}: number ${value} is less than minimum ${active.minimum}`);
        }
    }

    if (typeof value === "string") {
        if (active.minLength !== undefined && value.length < active.minLength) {
            errors.push(`${instancePath}: string shorter than minLength ${active.minLength}`);
        }
        if (active.pattern !== undefined && !new RegExp(active.pattern).test(value)) {
            errors.push(
                `${instancePath}: string ${JSON.stringify(value)} does not match ${active.pattern}`
            );
        }
    }

    if (Array.isArray(value)) {
        if (active.minItems !== undefined && value.length < active.minItems) {
            errors.push(`${instancePath}: array shorter than minItems ${active.minItems}`);
        }
        if (active.maxItems !== undefined && value.length > active.maxItems) {
            errors.push(`${instancePath}: array longer than maxItems ${active.maxItems}`);
        }
        if (active.uniqueItems) {
            const seen = new Set<string>();
            for (const entry of value) {
                const key = stringifyJson(entry, { indent: 0, trailingNewline: false });
                if (seen.has(key)) {
                    errors.push(`${instancePath}: array contains duplicate item ${key}`);
                    break;
                }
                seen.add(key);
            }
        }
        if (active.items) {
            value.forEach((entry, index) => {
                errors.push(
                    ...validateAgainstSchema(
                        entry,
                        active.items!,
                        root,
                        `${instancePath}[${index}]`
                    )
                );
            });
        }
    }

    if (value && typeof value === "object" && !Array.isArray(value)) {
        const record = value as Record<string, unknown>;
        const recordKeys = Object.keys(record);
        if (active.minProperties !== undefined && recordKeys.length < active.minProperties) {
            errors.push(
                `${instancePath}: object has fewer than minProperties ${active.minProperties}`
            );
        }
        for (const req of active.required ?? []) {
            if (!(req in record)) {
                errors.push(`${instancePath}: missing required property '${req}'`);
            }
        }
        const definedProps = active.properties ?? {};
        for (const key of recordKeys) {
            if (key in definedProps) {
                errors.push(
                    ...validateAgainstSchema(
                        record[key],
                        definedProps[key],
                        root,
                        `${instancePath}.${key}`
                    )
                );
            } else if (active.additionalProperties === false) {
                errors.push(`${instancePath}: unexpected property '${key}'`);
            } else if (
                active.additionalProperties &&
                typeof active.additionalProperties === "object"
            ) {
                errors.push(
                    ...validateAgainstSchema(
                        record[key],
                        active.additionalProperties,
                        root,
                        `${instancePath}.${key}`
                    )
                );
            }
        }
    }

    for (const sub of active.allOf ?? []) {
        errors.push(...validateAgainstSchema(value, sub, root, instancePath));
    }

    if (active.anyOf) {
        const anyMatched = active.anyOf.some(
            (sub) => validateAgainstSchema(value, sub, root, instancePath).length === 0
        );
        if (!anyMatched) {
            errors.push(`${instancePath}: value did not match anyOf`);
        }
    }

    if (active.oneOf) {
        const matchCount = active.oneOf.filter(
            (sub) => validateAgainstSchema(value, sub, root, instancePath).length === 0
        ).length;
        if (matchCount !== 1) {
            errors.push(`${instancePath}: expected exactly 1 oneOf match, got ${matchCount}`);
        }
    }

    if (active.not) {
        if (validateAgainstSchema(value, active.not, root, instancePath).length === 0) {
            errors.push(`${instancePath}: value matched disallowed 'not' schema`);
        }
    }

    if (active.if) {
        const ifMatched = validateAgainstSchema(value, active.if, root, instancePath).length === 0;
        if (ifMatched && active.then) {
            errors.push(...validateAgainstSchema(value, active.then, root, instancePath));
        } else if (!ifMatched && active.else) {
            errors.push(...validateAgainstSchema(value, active.else, root, instancePath));
        }
    }

    return errors;
};

const readSchema = (fileName: string): JsonSchema =>
    JSON.parse(
        fs.readFileSync(path.join(process.cwd(), "schemas", fileName), "utf-8")
    ) as JsonSchema;

const assertMatchesSchema = (value: unknown, schema: JsonSchema, label: string): void => {
    const errors = validateAgainstSchema(value, schema);
    assert.deepEqual(errors, [], `${label} schema errors:\n${errors.join("\n")}`);
};

const assertRejectsSchema = (value: unknown, schema: JsonSchema, label: string): void => {
    const errors = validateAgainstSchema(value, schema);
    assert.ok(errors.length > 0, `${label} should fail schema validation`);
};

const createSampleComplexTree = (): PersistedTreeModel => ({
    version: DOCUMENT_VERSION,
    name: "combat",
    desc: "战斗主树",
    prefix: "H",
    export: true,
    group: ["Server", "Core", "Client", "Core"],
    variables: {
        imports: ["vars/z.json", "vars/a.json", "vars/a.json"],
        locals: [
            { name: "zeta", desc: "Z" },
            { name: "Alpha", desc: "A" },
            { name: "alpha", desc: "a" },
        ],
    },
    custom: {
        zeta: 1,
        Alpha: true,
        $condition_type: "local",
        nested: {
            root: { z: 1, a: 2 },
            children: { b: 1, A: 2 },
        },
    },
    root: {
        uuid: "rootUuid01",
        id: "1",
        name: "Selector",
        desc: "根节点",
        debug: true,
        disabled: true,
        input: ["target", ""],
        output: ["result"],
        args: {
            zebra: 1,
            Alpha: "x",
            root: { b: 2, a: 1 },
            "10": "ten",
            "2": "two",
        },
        conditions: [
            {
                abort: "lower",
                desc: "优先级条件",
                variables: {
                    imports: ["vars/cond-b.json", "vars/cond-a.json"],
                    locals: [
                        { name: "range", desc: "范围" },
                        { name: "Range", desc: "大范围" },
                    ],
                },
                custom: {
                    maintainPriority: 2,
                    enterPriority: 2,
                },
                root: {
                    uuid: "condRoot01",
                    id: "1.1-1",
                    name: "Sequence",
                    desc: "条件根",
                    children: [
                        {
                            uuid: "condLeaf01",
                            id: "1.1-2",
                            name: "Check",
                            args: { value: "range > 0" },
                        },
                    ],
                },
            },
        ],
        children: [
            {
                uuid: "subRef0001",
                id: "2",
                name: "Sequence",
                path: "sub/leaf.json" as WorkdirRelativeJsonPath,
            },
        ],
    },
    overrides: {
        zNodeUuid1: {
            desc: "覆盖说明",
            debug: false,
            disabled: false,
            input: ["inVar"],
            output: ["outVar"],
            args: { b: 2, A: 1 },
            conditions: [
                {
                    abort: "self",
                    desc: "覆盖条件",
                    custom: {},
                    variables: {
                        imports: ["vars/b.json", "vars/a.json"],
                        locals: [
                            { name: "b", desc: "" },
                            { name: "a", desc: "" },
                        ],
                    },
                    root: {
                        uuid: "ovCond0001",
                        id: "2.1-1",
                        name: "Check",
                        args: { value: "true" },
                    },
                },
            ],
        },
        ANodeUuid1: {
            debug: false,
        },
    },
});

export const canonicalSerializationSharedTests: SharedTestCase[] = [
    {
        name: "serializes tree, node, condition, override, and varDecl keys in human-readable semantic order",
        run() {
            const serialized = serializePersistedTree(createSampleComplexTree());
            assert.equal(serialized.endsWith("\n"), true);
            assert.equal(serialized.endsWith("\n\n"), false);

            const parsed = JSON.parse(serialized) as Record<string, unknown>;
            assert.deepEqual(Object.keys(parsed), [
                "version",
                "name",
                "desc",
                "prefix",
                "export",
                "group",
                "variables",
                "custom",
                "root",
                "overrides",
            ]);

            const variables = parsed.variables as {
                imports: string[];
                locals: Array<Record<string, unknown>>;
            };
            assert.deepEqual(Object.keys(variables), ["imports", "locals"]);
            assert.deepEqual(Object.keys(variables.locals[0]), ["name", "desc"]);

            const root = parsed.root as Record<string, unknown>;
            assert.deepEqual(Object.keys(root), [
                "id",
                "name",
                "desc",
                "uuid",
                "debug",
                "disabled",
                "input",
                "output",
                "args",
                "conditions",
                "children",
            ]);

            const child = (root.children as Array<Record<string, unknown>>)[0];
            assert.deepEqual(Object.keys(child), ["id", "name", "uuid", "path"]);

            const condition = (root.conditions as Array<Record<string, unknown>>)[0];
            assert.deepEqual(Object.keys(condition), [
                "abort",
                "desc",
                "variables",
                "custom",
                "root",
            ]);
            assert.deepEqual(Object.keys(condition.root as Record<string, unknown>), [
                "id",
                "name",
                "desc",
                "uuid",
                "children",
            ]);

            const overrides = parsed.overrides as Record<string, Record<string, unknown>>;
            assert.deepEqual(Object.keys(overrides), ["ANodeUuid1", "zNodeUuid1"]);
            assert.deepEqual(Object.keys(overrides.zNodeUuid1), [
                "desc",
                "debug",
                "disabled",
                "input",
                "output",
                "args",
                "conditions",
            ]);
            assert.equal(overrides.zNodeUuid1.debug, false);
            assert.equal(overrides.zNodeUuid1.disabled, false);

            // Empty custom on override conditions is pruned while non-empty variables stay sorted.
            const overrideCondition = (
                overrides.zNodeUuid1.conditions as Array<Record<string, unknown>>
            )[0];
            assert.deepEqual(Object.keys(overrideCondition), [
                "abort",
                "desc",
                "variables",
                "root",
            ]);
        },
    },
    {
        name: "keeps dynamic maps and nested args/custom objects sorted by locale-independent code-point order",
        run() {
            const serialized = serializePersistedTree(createSampleComplexTree());
            const parsed = JSON.parse(serialized) as {
                custom: {
                    nested: { root: Record<string, unknown>; children: Record<string, unknown> };
                };
                root: { args: { root: Record<string, unknown> } & Record<string, unknown> };
            };

            // Numeric keys sort numerically first, then code-point order (uppercase before lowercase).
            assert.deepEqual(Object.keys(parsed.root.args), ["2", "10", "Alpha", "root", "zebra"]);
            assert.deepEqual(Object.keys(parsed.root.args.root), ["a", "b"]);
            assert.deepEqual(Object.keys(parsed.custom), [
                "$condition_type",
                "Alpha",
                "nested",
                "zeta",
            ]);
            assert.deepEqual(Object.keys(parsed.custom.nested.root), ["a", "z"]);
            assert.deepEqual(Object.keys(parsed.custom.nested.children), ["A", "b"]);

            // Mixed-case keys compare strictly by UTF-16 code point ('Z' < 'a').
            assert.ok(compareCodePoint("Z", "a") < 0);
            const mixed = stringifyJson(
                { a: 1, Z: 2, "": 3, "10": 4, "2": 5 },
                { indent: 2, trailingNewline: false }
            );
            assert.deepEqual(Object.keys(JSON.parse(mixed) as Record<string, unknown>), [
                "2",
                "10",
                "",
                "Z",
                "a",
            ]);
        },
    },
    {
        name: "canonicalizes set arrays and preserves strict parse-serialize idempotency",
        run() {
            const tree = createSampleComplexTree();
            tree.root.children![0].input = [];
            tree.root.children![0].output = [];

            const first = serializePersistedTree(tree);
            const reparsed = parsePersistedTreeContent(first);
            const second = serializePersistedTree(reparsed);
            assert.equal(second, first);

            assert.deepEqual(reparsed.group, ["Client", "Core", "Server"]);
            assert.deepEqual(reparsed.variables.imports, ["vars/a.json", "vars/z.json"]);
            assert.deepEqual(
                reparsed.variables.locals.map((entry) => entry.name),
                ["Alpha", "alpha", "zeta"]
            );
            assert.deepEqual(reparsed.root.conditions?.[0].variables?.imports, [
                "vars/cond-a.json",
                "vars/cond-b.json",
            ]);
            assert.deepEqual(
                reparsed.root.conditions?.[0].variables?.locals.map((entry) => entry.name),
                ["Range", "range"]
            );
            assert.equal(reparsed.root.children?.[0].input, undefined);
            assert.equal(reparsed.root.children?.[0].output, undefined);

            // Ordered arrays keep their semantic order.
            assert.deepEqual(reparsed.root.input, ["target", ""]);

            // Reordering group/imports/locals in updateTreeMeta is a noop once canonicalized.
            const noop = reduceDocumentMutation(
                {
                    type: "updateTreeMeta",
                    payload: {
                        desc: reparsed.desc,
                        prefix: reparsed.prefix,
                        export: reparsed.export,
                        group: ["Server", "Client", "Core"],
                        variables: {
                            imports: ["vars/z.json", "vars/a.json"],
                            locals: [...reparsed.variables.locals].reverse(),
                        },
                    },
                },
                { tree: reparsed, nodeDefs: [] }
            );
            assert.equal(noop.status, "noop");
        },
    },
    {
        name: "formats empty containers inline and emits valid RFC 8259 JSON for edge cases",
        run() {
            const minimalTree: PersistedTreeModel = {
                version: DOCUMENT_VERSION,
                name: "empty",
                prefix: "",
                group: [],
                variables: { imports: [], locals: [] },
                custom: {},
                root: { uuid: "root000001", id: "1", name: "Sequence" },
                overrides: {},
            };
            const text = serializePersistedTree(minimalTree);
            assert.match(text, /"group": \[\],/);
            assert.match(text, /"imports": \[\],/);
            assert.match(text, /"locals": \[\]/);
            assert.match(text, /"custom": \{\},/);
            assert.match(text, /"overrides": \{\}\n\}\n$/);

            const edge = stringifyJson(
                {
                    'quote"and\\slash\nctrl\u0001': "line1\r\nline2\u0000",
                    arr: [1, undefined, NaN, Infinity, -Infinity, -0, 5000000000, 1e30, 0.1 + 0.2],
                },
                { indent: 2 }
            );
            assert.equal(edge.endsWith("\n"), true);
            const parsed = JSON.parse(edge) as Record<string, unknown>;
            assert.equal(parsed['quote"and\\slash\nctrl\u0001'], "line1\nline2\u0000");
            assert.deepEqual(parsed.arr, [1, null, null, null, null, 0, 5000000000, 1e30, 0.3]);

            const compact = stringifyJson({ b: 1, a: [] }, { indent: 0 });
            assert.equal(compact, '{"a":[],"b":1}');
        },
    },
    {
        name: "serializes node previews, node configs, and workspace settings in semantic order",
        run() {
            const nodeText = stringifyNodeJson(
                {
                    children: [{ name: "Wait", id: "2", uuid: "c1" }],
                    uuid: "n1",
                    name: "Sequence",
                    id: "1",
                    desc: "parent",
                },
                { trailingNewline: false }
            );
            assert.equal(nodeText.endsWith("\n"), false);
            assert.deepEqual(Object.keys(JSON.parse(nodeText) as Record<string, unknown>), [
                "id",
                "name",
                "desc",
                "uuid",
                "children",
            ]);

            const defsText = stringifyNodeDefsJson([
                {
                    doc: "help",
                    args: [
                        {
                            options: [
                                { source: [{ value: 1, name: "One" }], match: { mode: [1] } },
                            ],
                            desc: "time",
                            type: "int",
                            name: "time",
                        },
                    ],
                    desc: "wait",
                    type: "Action",
                    group: ["Core"],
                    children: 0,
                    name: "Wait",
                },
            ]);
            const parsedDefs = JSON.parse(defsText) as Array<Record<string, unknown>>;
            assert.deepEqual(Object.keys(parsedDefs[0]), [
                "name",
                "type",
                "group",
                "children",
                "desc",
                "args",
                "doc",
            ]);
            const arg = (parsedDefs[0].args as Array<Record<string, unknown>>)[0];
            assert.deepEqual(Object.keys(arg), ["name", "type", "desc", "options"]);
            const bucket = (arg.options as Array<Record<string, unknown>>)[0];
            assert.deepEqual(Object.keys(bucket), ["match", "source"]);
            assert.deepEqual(Object.keys((bucket.source as Array<Record<string, unknown>>)[0]), [
                "name",
                "value",
            ]);

            const wsText = stringifyWorkspaceJson({
                settings: {
                    customFields: {
                        condition: [{ script: "p", required: true, type: "int", key: "prio" }],
                        tree: [{ when: "hasConditions", default: "local", key: "$condition_type" }],
                    },
                    strictGroup: true,
                    buildScript: "scripts/build.ts",
                    checkExpr: true,
                },
            });
            const parsedWs = JSON.parse(wsText) as { settings: Record<string, unknown> };
            assert.deepEqual(Object.keys(parsedWs.settings), [
                "checkExpr",
                "strictGroup",
                "buildScript",
                "customFields",
            ]);
            const cf = parsedWs.settings.customFields as Record<
                string,
                Array<Record<string, unknown>>
            >;
            assert.deepEqual(Object.keys(cf), ["tree", "condition"]);
            assert.deepEqual(Object.keys(cf.tree[0]), ["key", "default", "when"]);
            assert.deepEqual(Object.keys(cf.condition[0]), ["key", "type", "required", "script"]);
        },
    },
    {
        name: "validates all serialized sample trees, workspace, node-config, and built trees against formal JSON Schemas",
        async run() {
            const treeSchema = readSchema("tree.schema.json");
            const builtTreeSchema = readSchema("built-tree.schema.json");
            const workspaceSchema = readSchema("workspace.schema.json");
            const nodeConfigSchema = readSchema("node-config.schema.json");

            assertMatchesSchema(
                JSON.parse(
                    fs.readFileSync(
                        path.join(process.cwd(), "sample/workspace.b3-workspace"),
                        "utf-8"
                    )
                ),
                workspaceSchema,
                "sample/workspace.b3-workspace"
            );

            const sampleNodeDefs = JSON.parse(
                fs.readFileSync(path.join(process.cwd(), "sample/node-config.b3-setting"), "utf-8")
            );
            assertMatchesSchema(sampleNodeDefs, nodeConfigSchema, "sample/node-config.b3-setting");
            assertMatchesSchema(
                { $schema: "./node-config.schema.json", nodes: sampleNodeDefs },
                nodeConfigSchema,
                "wrapped node-config"
            );

            const sampleTreeFiles = [
                "sample/vars/declare-core.json",
                "sample/vars/declare-vars.json",
                "sample/vars/subtree.json",
                "sample/vars/test.json",
                "sample/vars/test-subtree.json",
                "sample/vars/test-vars.json",
                "sample/workdir/hero.json",
                "sample/workdir/monster.json",
                "sample/workdir/sub/subtree1.json",
                "sample/workdir/sub/subtree2.json",
                "sample/workdir/subtree1.json",
                "sample/workdir/subtree2.json",
            ];
            for (const relativePath of sampleTreeFiles) {
                const parsed = parsePersistedTreeContent(
                    fs.readFileSync(path.join(process.cwd(), relativePath), "utf-8"),
                    relativePath
                );
                const canonical = JSON.parse(serializePersistedTree(parsed));
                assertMatchesSchema(canonical, treeSchema, relativePath);
            }

            assertMatchesSchema(
                JSON.parse(serializePersistedTree(createSampleComplexTree())),
                treeSchema,
                "complex sample tree"
            );

            // Real build output obeys semantic order and passes built-tree.schema.json.
            const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "behavior3-schema-build-"));
            try {
                const outputDir = path.join(rootDir, "dist");
                fs.writeFileSync(
                    path.join(rootDir, "workspace.b3-workspace"),
                    stringifyWorkspaceJson({ settings: { checkExpr: true, strictGroup: true } })
                );
                fs.writeFileSync(
                    path.join(rootDir, "node-config.b3-setting"),
                    stringifyNodeDefsJson([
                        {
                            name: "Selector",
                            type: "Composite",
                            group: ["Core"],
                            children: -1,
                            preemptive: true,
                            status: ["|success", "&failure", "|running"],
                        },
                        {
                            name: "Check",
                            type: "Condition",
                            group: ["Core"],
                            children: 0,
                            status: ["success", "failure"],
                            args: [{ name: "value", type: "expr", desc: "expr" }],
                        },
                        {
                            name: "Log",
                            type: "Action",
                            group: ["Core"],
                            children: 0,
                            status: ["success"],
                            args: [{ name: "message", type: "string", desc: "msg" }],
                        },
                    ])
                );
                fs.writeFileSync(
                    path.join(rootDir, "sub.json"),
                    serializePersistedTree({
                        version: DOCUMENT_VERSION,
                        name: "sub",
                        prefix: "",
                        export: false,
                        group: ["Core"],
                        variables: { imports: [], locals: [] },
                        custom: {},
                        root: {
                            uuid: "subRoot001",
                            id: "1",
                            name: "Log",
                            args: { message: "from sub" },
                        },
                        overrides: {},
                    })
                );
                fs.writeFileSync(
                    path.join(rootDir, "main.json"),
                    serializePersistedTree({
                        version: DOCUMENT_VERSION,
                        name: "main",
                        desc: "built sample",
                        prefix: "B",
                        export: true,
                        group: ["Core"],
                        variables: {
                            imports: [],
                            locals: [{ name: "hp", desc: "HP" }],
                        },
                        custom: { tag: "boss" },
                        root: {
                            uuid: "mainRoot01",
                            id: "1",
                            name: "Selector",
                            children: [
                                {
                                    uuid: "subRef0001",
                                    id: "2",
                                    name: "Log",
                                    path: "sub.json" as WorkdirRelativeJsonPath,
                                    conditions: [
                                        {
                                            abort: "lower",
                                            desc: "HP check",
                                            custom: { enterPriority: 2 },
                                            root: {
                                                uuid: "condNode01",
                                                id: "2.1-1",
                                                name: "Check",
                                                args: { value: "hp > 0" },
                                            },
                                        },
                                    ],
                                },
                            ],
                        },
                        overrides: {
                            subRoot001: { args: { message: "overridden" } },
                        },
                    })
                );

                const result = await buildBehaviorProject({
                    projectPath: rootDir,
                    outputDir,
                });
                assert.equal(result.hasError, false);

                const builtText = fs.readFileSync(path.join(outputDir, "main.json"), "utf-8");
                assert.equal(builtText.endsWith("\n"), true);
                const builtTree = JSON.parse(builtText) as Record<string, unknown>;
                assertMatchesSchema(builtTree, builtTreeSchema, "built main.json");
                assert.deepEqual(Object.keys(builtTree), [
                    "version",
                    "name",
                    "desc",
                    "prefix",
                    "export",
                    "group",
                    "variables",
                    "custom",
                    "root",
                ]);
                assert.equal("overrides" in builtTree, false);
                const builtRoot = builtTree.root as Record<string, unknown>;
                assert.deepEqual(Object.keys(builtRoot), ["id", "name", "children"]);
                assert.equal(builtRoot.id, "B1");
                const builtChild = (builtRoot.children as Array<Record<string, unknown>>)[0];
                assert.deepEqual(Object.keys(builtChild), [
                    "id",
                    "name",
                    "path",
                    "args",
                    "conditions",
                    "children",
                ]);
                assert.equal(builtChild.id, "B2");
                assert.deepEqual(builtChild.args, { message: "overridden" });
            } finally {
                fs.rmSync(rootDir, { recursive: true, force: true });
            }
        },
    },
    {
        name: "rejects invalid source trees, built trees, workspace configs, and node definitions in formal JSON Schemas",
        run() {
            const treeSchema = readSchema("tree.schema.json");
            const builtTreeSchema = readSchema("built-tree.schema.json");
            const workspaceSchema = readSchema("workspace.schema.json");
            const nodeConfigSchema = readSchema("node-config.schema.json");

            const validTree = JSON.parse(serializePersistedTree(createSampleComplexTree()));

            // Legacy semver string versions remain accepted in tree.schema.json for gradual migration
            assertMatchesSchema(
                { ...validTree, version: "2.8.0" },
                treeSchema,
                "legacy 2.8.0 source tree"
            );

            // Invalid tree versions
            assertRejectsSchema({ ...validTree, version: 0 }, treeSchema, "zero version");
            assertRejectsSchema({ ...validTree, version: -1 }, treeSchema, "negative version");
            assertRejectsSchema({ ...validTree, version: 2.9 }, treeSchema, "float version");
            assertRejectsSchema(
                { ...validTree, version: "bad" },
                treeSchema,
                "non-semver string version"
            );

            // Unknown top-level key
            assertRejectsSchema({ ...validTree, extra: 1 }, treeSchema, "unknown top-level key");
            // Invalid abort mode
            const badAbort = structuredClone(validTree);
            badAbort.root.conditions[0].abort = "invalid";
            assertRejectsSchema(badAbort, treeSchema, "invalid abort mode");
            // Nested condition inside condition tree
            const nestedCondition = structuredClone(validTree);
            nestedCondition.root.conditions[0].root.conditions = [
                { abort: "none", root: { id: "1", name: "Check", uuid: "x1" } },
            ];
            assertRejectsSchema(nestedCondition, treeSchema, "nested condition");
            // Disallowed relative traversal path
            const badPath = structuredClone(validTree);
            badPath.variables.imports = ["../escape.json"];
            assertRejectsSchema(badPath, treeSchema, "parent traversal import path");
            // Disallowed URI path
            const uriPath = structuredClone(validTree);
            uriPath.root.children[0].path = "file:///abs.json";
            assertRejectsSchema(uriPath, treeSchema, "uri subtree path");
            // Null custom value
            const nullCustom = structuredClone(validTree);
            nullCustom.custom.bad = null;
            assertRejectsSchema(nullCustom, treeSchema, "null custom value");

            // Built tree forbids uuid, overrides, and non-integer versions
            assertRejectsSchema(
                {
                    version: "2.8.0",
                    name: "bad",
                    group: [],
                    root: { id: "1", name: "Sequence" },
                },
                builtTreeSchema,
                "built tree with legacy string version"
            );
            assertRejectsSchema(
                {
                    version: 0,
                    name: "bad",
                    group: [],
                    root: { id: "1", name: "Sequence" },
                },
                builtTreeSchema,
                "built tree with zero version"
            );
            assertRejectsSchema(
                {
                    version: DOCUMENT_VERSION,
                    name: "bad",
                    group: [],
                    overrides: {},
                    root: { id: "1", name: "Sequence" },
                },
                builtTreeSchema,
                "built tree with overrides"
            );
            assertRejectsSchema(
                {
                    version: DOCUMENT_VERSION,
                    name: "bad",
                    group: [],
                    root: { id: "1", name: "Sequence", uuid: "leak" },
                },
                builtTreeSchema,
                "built tree node with uuid"
            );

            // Workspace customFields scope constraints
            assertRejectsSchema(
                {
                    settings: {
                        customFields: {
                            tree: [{ key: "bad", script: "onlyForCondition" }],
                        },
                    },
                },
                workspaceSchema,
                "tree customField with script"
            );
            assertRejectsSchema(
                {
                    settings: {
                        customFields: {
                            tree: [{ key: "bad", type: "int", default: "$nodeId" }],
                        },
                    },
                },
                workspaceSchema,
                "tree customField with $nodeId"
            );
            assertRejectsSchema(
                {
                    settings: {
                        customFields: {
                            condition: [{ key: "bad", when: "hasConditions", default: "x" }],
                        },
                    },
                },
                workspaceSchema,
                "condition customField with when"
            );
            assertRejectsSchema(
                {
                    settings: {
                        customFields: {
                            condition: [{ key: "bad", required: true }],
                        },
                    },
                },
                workspaceSchema,
                "required condition customField without default or script"
            );
            assertRejectsSchema(
                {
                    settings: {
                        customFields: {
                            condition: [
                                {
                                    key: "bad",
                                    type: "int",
                                    default: "$nodeId",
                                    options: [{ name: "One", value: 1 }],
                                },
                            ],
                        },
                    },
                },
                workspaceSchema,
                "$nodeId with options"
            );

            // Node config constraints
            assertRejectsSchema(
                [{ name: "Bad", type: "UnknownType" }],
                nodeConfigSchema,
                "invalid node type"
            );
            assertRejectsSchema(
                [{ name: "Bad", type: "Action", children: 4 }],
                nodeConfigSchema,
                "invalid children arity"
            );
            assertRejectsSchema(
                [{ name: "Bad", type: "Action", args: [{ name: "x", type: "date" }] }],
                nodeConfigSchema,
                "invalid arg type"
            );
        },
    },
    {
        name: "upgrades legacy string document versions to integer version 3 while preserving newer version guards",
        run() {
            assert.equal(DOCUMENT_VERSION, 3);
            assert.equal(compareDocumentVersion("2.1.0", DOCUMENT_VERSION), -1);
            assert.equal(compareDocumentVersion("2.8.0", DOCUMENT_VERSION), -1);
            assert.equal(compareDocumentVersion("2.9.0", DOCUMENT_VERSION), -1);
            assert.equal(compareDocumentVersion(2, DOCUMENT_VERSION), -1);
            assert.equal(compareDocumentVersion(3, DOCUMENT_VERSION), 0);
            assert.equal(compareDocumentVersion(4, DOCUMENT_VERSION), 1);
            assert.equal(compareDocumentVersion("3.1.0", DOCUMENT_VERSION), 1);
            assert.equal(isDocumentVersionNewer("2.8.0"), false);
            assert.equal(isDocumentVersionNewer(3), false);
            assert.equal(isDocumentVersionNewer(4), true);

            const legacyJson = JSON.stringify({
                version: "2.8.0",
                name: "legacy",
                root: { id: "1", name: "Sequence", uuid: "root000001" },
            });
            const upgraded = parsePersistedTreeContent(legacyJson);
            assert.equal(upgraded.version, 3);
            const serialized = JSON.parse(serializePersistedTree(upgraded)) as { version: unknown };
            assert.equal(serialized.version, 3);

            const newerJson = JSON.stringify({
                version: 4,
                name: "future",
                root: { id: "1", name: "Sequence", uuid: "root000002" },
            });
            const newer = parsePersistedTreeContent(newerJson);
            assert.equal(newer.version, 4);

            for (const badVersion of [0, -1, 2.5, "", null, true]) {
                assert.throws(
                    () =>
                        parsePersistedTreeContent(
                            JSON.stringify({
                                version: badVersion,
                                name: "bad",
                                root: { id: "1", name: "Sequence", uuid: "root000003" },
                            })
                        ),
                    /tree file version must be a positive integer or non-empty string/
                );
            }
        },
    },
];
