import JSON5 from "json5";

// Adapted from original: removed Node.js fs/path imports (browser-safe version)

export const isJsonEqual = (left: unknown, right: unknown): boolean =>
    JSON.stringify(left) === JSON.stringify(right);

export const stringifyCompactJson5 = (value: unknown): string | undefined => {
    if (value == null) {
        return undefined;
    }

    try {
        return JSON5.stringify(value);
    } catch {
        return String(value);
    }
};

export const stringifySearchValueAsJson5 = (value: unknown): string => {
    if (typeof value === "string") {
        return value;
    }
    if (typeof value === "number" || typeof value === "boolean") {
        return String(value);
    }
    return stringifyCompactJson5(value) ?? "";
};

export type Tag = {
    // Metadata keys are consumed by this serializer and skipped from output.
    ["!name"]?: string;
    ["!type"]?: string;
    ["!stringify"]?: (v: TValue, ctx: StringifyContext) => void;
    ["!ignore"]?: { [k: string]: boolean };
};

export type TValue = boolean | number | string | null | undefined | TObject | TArray;
export type TObject = { [k: string | number]: TValue } & Tag;
export type TArray = TValue[] & Tag;

export class StringBuffer {
    readonly data: string[] = [];

    private _indent: number;
    private _indentCount: number = 0;

    constructor(indent: number) {
        this._indent = indent;
    }

    get indentCount() {
        return this._indentCount;
    }

    indent() {
        this._indentCount += this._indent;
    }

    unindent() {
        this._indentCount -= this._indent;
    }

    padding() {
        // An indent of 0 switches the writer into compact single-line mode.
        if (this._indent > 0) {
            this.data.push(" ".repeat(this._indentCount));
        }
    }

    linefeed() {
        if (this._indent > 0) {
            this.data.push("\n");
        }
    }

    writeLine(value: string) {
        this.padding();
        this.data.push(value);
        this.linefeed();
    }

    writeLines(value: string) {
        for (const line of value.split("\n")) {
            this.writeLine(line);
        }
    }

    writeString(value: string) {
        this.data.push(value);
    }

    toString() {
        return this.data.join("");
    }
}

export const isNumericKey = (key: string) => {
    if (typeof key !== "string") return false;
    if (/^-?\d+$/.test(key)) {
        try {
            // BigInt keeps integer-like keys exact instead of rounding through Number.
            return String(BigInt(key)) === key;
        } catch {
            return false;
        }
    }
    const num = Number(key);
    return !isNaN(num) && String(num) === key;
};

export const compareCodePoint = (left: string, right: string): number =>
    left < right ? -1 : left > right ? 1 : 0;

export type JsonKeyOrder = readonly string[];

export interface JsonOrderRule {
    /** Known fields emitted first in semantic order; extra keys follow in code-point order. */
    readonly keys?: JsonKeyOrder;
    /** Order rules for named properties of this object. */
    readonly properties?: Readonly<Record<string, JsonOrderRule>>;
    /** Order rule for values of dynamic dictionary entries (e.g. `overrides` map). */
    readonly additionalProperties?: JsonOrderRule;
    /** Order rule for elements when this rule is applied to an array. */
    readonly items?: JsonOrderRule;
}

export const escape = (value: string) => {
    return JSON.stringify(value.replaceAll("\r\n", "\n")).slice(1, -1);
};

const sortFallbackKeys = (ks: string[]): string[] => {
    // Keep emitted files stable across all OS locales: finite numeric keys by value, then code-point order.
    const numKeys: string[] = [];
    const strKeys: string[] = [];
    for (const k of ks) {
        const num = Number(k);
        if (k.trim() !== "" && !isNaN(num) && isFinite(num)) {
            numKeys.push(k);
        } else {
            strKeys.push(k);
        }
    }
    numKeys.sort((a, b) => Number(a) - Number(b) || compareCodePoint(a, b));
    strKeys.sort(compareCodePoint);
    return [...numKeys, ...strKeys];
};

export const keys = (
    o: object,
    filter?: (v: TValue) => boolean,
    ignore?: { [k: string]: boolean },
    keyOrder?: JsonKeyOrder
) => {
    const value = o as TObject;
    // Drop serializer metadata and caller-ignored fields before ordering.
    const ks = Object.keys(value).filter(
        (k) => !k.startsWith("!") && (!ignore || !ignore[k]) && (!filter || filter(value[k]))
    );

    if (!keyOrder?.length) {
        return sortFallbackKeys(ks);
    }

    const present = new Set(ks);
    const ordered: string[] = [];
    const orderedSet = new Set<string>();
    for (const k of keyOrder) {
        if (present.has(k) && !orderedSet.has(k)) {
            ordered.push(k);
            orderedSet.add(k);
        }
    }
    const remaining = ks.filter((k) => !orderedSet.has(k));
    return remaining.length ? [...ordered, ...sortFallbackKeys(remaining)] : ordered;
};

export type StringifyContext = {
    readonly format: "json" | "lua" | "ts" | string;
    readonly indent: number;
    readonly precision?: number;
    readonly buffer: StringBuffer;
    readonly writeValue: (value: TValue) => void;
    readonly writeArray: (value: TArray) => void;
    readonly writeObject: (value: TObject) => void;
};

const numberToString = (value: number, precision?: number) => {
    if (!Number.isFinite(value)) {
        return "null";
    }
    if (Object.is(value, -0)) {
        return "0";
    }
    if (Number.isInteger(value) && Math.abs(value) < 1e21) {
        return String(value);
    }
    if (Math.abs(value) >= 1e21) {
        return String(value);
    }
    // Clamp floating point noise to the configured precision, then remove fractional trailing zeroes.
    const formatted = value.toFixed(precision);
    const trimmed = formatted.includes(".") ? formatted.replace(/\.?0+$/, "") : formatted;
    return trimmed === "-0" ? "0" : trimmed;
};

export type JsonStringifyOption = {
    indent?: number;
    precision?: number;
    orderRule?: JsonOrderRule;
    trailingNewline?: boolean;
};

export const stringifyJson = (data: unknown, option?: JsonStringifyOption) => {
    // Tracks the current object path for clearer overflow errors during recursive writes.
    const stacks: string[] = [];
    const indent = Math.max(option?.indent ?? 4, 0);
    const precision = option?.precision ?? 10;
    const trailingNewline = option?.trailingNewline ?? indent > 0;
    const buffer = new StringBuffer(indent);
    const ctx: StringifyContext = {
        format: "json",
        indent,
        precision,
        buffer,
        writeValue: (value) => writeJsonValue(value),
        writeArray: (value) => writeJsonArray(value),
        writeObject: (value) => writeJsonObject(value),
    };

    function writeJsonValue(value: TValue, rule?: JsonOrderRule) {
        if (typeof value === "number") {
            buffer.writeString(numberToString(value, ctx.precision));
        } else if (typeof value === "boolean") {
            buffer.writeString(value.toString());
        } else if (value === null || value === undefined) {
            buffer.writeString("null");
        } else if (typeof value === "string") {
            buffer.writeString('"');
            buffer.writeString(escape(value));
            buffer.writeString('"');
        } else if (Array.isArray(value)) {
            writeJsonArray(value, rule);
        } else {
            writeJsonObject(value as TObject, rule);
        }
    }

    function writeJsonObject(value: TObject, rule?: JsonOrderRule) {
        if (stacks.length > 256) {
            throw new Error(`json stringify stack overflow: ${stacks.join("->")}`);
        }

        // Allow tagged objects to take over their own representation.
        if (value["!stringify"]) {
            value["!stringify"](value, ctx);
            return;
        }

        const ks = keys(value, (v) => v !== undefined, value["!ignore"], rule?.keys);
        if (ks.length === 0) {
            buffer.writeString("{}");
            return;
        }

        const space = ctx.indent > 0 ? " " : "";
        buffer.writeString("{");
        buffer.linefeed();
        buffer.indent();
        for (let i = 0; i < ks.length; i++) {
            const k = ks[i];
            const v = value[k];
            const childRule = rule?.properties?.[k] ?? rule?.additionalProperties;
            stacks.push(k);
            buffer.padding();
            buffer.writeString(`"${escape(k)}":${space}`);
            writeJsonValue(v, childRule);
            if (i < ks.length - 1) {
                buffer.writeString(",");
            }
            buffer.linefeed();
            stacks.pop();
        }
        buffer.unindent();
        buffer.padding();
        buffer.writeString("}");
    }

    function writeJsonArray(value: TArray, rule?: JsonOrderRule) {
        // Arrays share the same escape hatch as objects for legacy/custom formats.
        if (value["!stringify"]) {
            value["!stringify"](value, ctx);
            return;
        }

        if (value.length === 0) {
            buffer.writeString("[]");
            return;
        }

        buffer.writeString("[");
        buffer.linefeed();
        buffer.indent();
        for (let i = 0; i < value.length; i++) {
            const v = value[i];
            buffer.padding();
            writeJsonValue(v, rule?.items);
            if (i < value.length - 1) {
                buffer.writeString(",");
            }
            buffer.linefeed();
        }
        buffer.unindent();
        buffer.padding();
        buffer.writeString("]");
    }

    writeJsonValue(data as TValue, option?.orderRule);
    if (trailingNewline) {
        buffer.writeString("\n");
    }

    return buffer.toString();
};
