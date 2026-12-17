import assert from "node:assert/strict";
import {
    getNewerFileEditMessage,
    getNewerFileVersion,
    getNewerVersionMessage,
    getTreeFileVersion,
} from "../../src/editor-session/document/file-version";
import { defineSharedTests } from "../shared-test-types";

export const sessionFileVersionSharedTests = defineSharedTests([
    {
        name: "extracts tree file versions from valid positive integer or legacy string metadata",
        run() {
            assert.equal(getTreeFileVersion(`{"version":3}`), 3);
            assert.equal(getTreeFileVersion(`{"version":2}`), 2);
            assert.equal(getTreeFileVersion(`{"version":"2.8.0"}`), "2.8.0");
            assert.equal(getTreeFileVersion(`{"name":"legacy"}`), undefined);
            assert.equal(getTreeFileVersion(`{"version":0}`), undefined);
            assert.equal(getTreeFileVersion(`{"version":-1}`), undefined);
            assert.equal(getTreeFileVersion(`{"version":2.9}`), undefined);
            assert.equal(getTreeFileVersion(`{"version":""}`), undefined);
            assert.equal(getTreeFileVersion(`{"version":null}`), undefined);
            assert.equal(getTreeFileVersion(`not-json`), undefined);
        },
    },
    {
        name: "builds newer-file edit messages only for newer integer or legacy versions",
        run() {
            const newerNumeric = `{"version":4}`;
            assert.equal(getNewerFileVersion(newerNumeric), 4);
            assert.equal(
                getNewerFileEditMessage("en", newerNumeric),
                "This file is created by a newer version of Behavior3(4). Please upgrade to the latest version."
            );
            assert.equal(
                getNewerVersionMessage("zh", 4, "warn"),
                "此文件由新版本 Behavior3(4) 创建，请升级到最新版本。"
            );
            assert.equal(
                getNewerFileEditMessage("zh", newerNumeric),
                "此文件由新版本 Behavior3(4) 创建，请升级到最新版本后再编辑。"
            );

            const newerLegacy = `{"version":"999.0.0"}`;
            assert.equal(getNewerFileVersion(newerLegacy), "999.0.0");
            assert.equal(
                getNewerFileEditMessage("en", newerLegacy),
                "This file is created by a newer version of Behavior3(999.0.0). Please upgrade to the latest version."
            );
            assert.equal(getNewerFileVersion(`{"version":"3.1.0"}`), "3.1.0");

            assert.equal(getNewerFileEditMessage("en", `{"version":3}`), null);
            assert.equal(getNewerFileEditMessage("en", `{"version":2}`), null);
            assert.equal(getNewerFileEditMessage("en", `{"version":"2.8.0"}`), null);
            assert.equal(getNewerFileEditMessage("en", `{"version":"2.9.0"}`), null);
            assert.equal(getNewerFileEditMessage("en", `{"version":"0.0.1"}`), null);
        },
    },
]);
