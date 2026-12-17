import type { DocumentVersion } from "../../../webview/shared/b3type";
import {
    isDocumentVersionNewer,
    isValidDocumentVersion,
} from "../../../webview/shared/document-version";
import { translateRuntimeMessage } from "../../../webview/shared/runtime-i18n";
import type { EditorLanguage } from "../settings/editor-settings";

export function getTreeFileVersion(content: string): DocumentVersion | undefined {
    try {
        const fileData = JSON.parse(content) as { version?: unknown };
        return isValidDocumentVersion(fileData.version) ? fileData.version : undefined;
    } catch {
        return undefined;
    }
}

export function getNewerFileVersion(content: string): DocumentVersion | undefined {
    const fileVersion = getTreeFileVersion(content);
    return fileVersion !== undefined && isDocumentVersionNewer(fileVersion)
        ? fileVersion
        : undefined;
}

export function getNewerVersionMessage(
    language: EditorLanguage,
    fileVersion: DocumentVersion,
    mode: "warn" | "edit"
): string {
    if (mode === "warn") {
        return translateRuntimeMessage(language, "alertNewVersion", {
            version: fileVersion,
        });
    }

    return translateRuntimeMessage(language, "editor.newerVersionEditDenied", {
        version: fileVersion,
    });
}

export function getNewerFileEditMessage(language: EditorLanguage, content: string): string | null {
    const fileVersion = getNewerFileVersion(content);
    return fileVersion !== undefined ? getNewerVersionMessage(language, fileVersion, "edit") : null;
}
