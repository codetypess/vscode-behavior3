import type { BuildRuntime } from "./webview/shared/b3build-model";
export type { NodeDef } from "behavior3";
export type { DocumentVersion, NodeData, TreeData } from "./webview/shared/b3type";
export type {
    BatchDecorator,
    BatchHook,
    BatchHookClass,
    BatchScript,
    BuildEnv,
    CheckDecorator,
    BuildDecorator,
    CustomFieldDecorator,
    CustomFieldResolveContext,
    CustomFieldResolveReason,
    CustomFieldResolveResult,
    CustomFieldResolver,
    CustomFieldResolverClass,
    BuildHook,
    BuildHookClass,
    BuildLogger,
    BuildRuntime,
    BuildScript,
    FsLike,
    Hook,
    NodeFieldCheckContext,
    NodeFieldCheckResult,
    NodeFieldChecker,
    NodeFieldCheckerClass,
    NodeFieldKind,
    NodeFieldVisible,
    NodeFieldVisibleClass,
    NodeFieldVisibleContext,
    NodeFieldVisibleResult,
    NodeArg,
    NodeInputSlot,
    NodeOutputSlot,
    NodeSlotField,
    PathLike,
    VisibleDecorator,
} from "./webview/shared/b3build-model";

declare global {
    const behavior3: BuildRuntime;
}
