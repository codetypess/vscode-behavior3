import { DOCUMENT_VERSION, type DocumentVersion } from "./b3type";

export const isPositiveIntegerVersion = (value: unknown): value is number =>
    typeof value === "number" && Number.isInteger(value) && value > 0;

export const isValidDocumentVersion = (value: unknown): value is DocumentVersion =>
    isPositiveIntegerVersion(value) || (typeof value === "string" && value.trim().length > 0);

const parseDocumentVersionParts = (version: DocumentVersion): [number, number, number] => {
    if (typeof version === "number") {
        return [version, 0, 0];
    }

    const parts = version.trim().split(".").map(Number);
    return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0];
};

/**
 * Compares two Behavior3 document versions.
 * Integer versions `n` compare as `[n, 0, 0]`, so `3` is strictly newer than all legacy `2.x.x`
 * semver strings and strictly older than `4`, `"3.1.0"`, or `"999.0.0"`.
 */
export const compareDocumentVersion = (
    left: DocumentVersion,
    right: DocumentVersion
): number => {
    const leftParts = parseDocumentVersionParts(left);
    const rightParts = parseDocumentVersionParts(right);

    for (let index = 0; index < 3; index += 1) {
        const leftPart = leftParts[index] ?? 0;
        const rightPart = rightParts[index] ?? 0;

        if (leftPart > rightPart) {
            return 1;
        }
        if (leftPart < rightPart) {
            return -1;
        }
    }

    return 0;
};

export const isDocumentVersionNewer = (fileVersion: DocumentVersion): boolean => {
    return compareDocumentVersion(fileVersion, DOCUMENT_VERSION) > 0;
};
