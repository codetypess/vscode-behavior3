# Tree Editor Toggle Visibility

Status: Done
Date: 2026-11-27
Scope: Editor title toggle and F4 visibility

## Context and Root Cause

The toggle currently matches every `.json` resource, including package.json.

## Goals and Proposed Behavior

Show the toggle for the Behavior3 custom editor and text documents recognized by the existing behavior-tree JSON shape detector. Hide it for ordinary JSON and other files. Apply the same condition to F4. Evaluate each title resource independently, including split editors, and update when text content changes.

## Non-Goals

Do not change automatic opening, JSON recognition, or explicit open-with commands.

## Design and Implementation Plan

Publish recognized open text-document URI strings through a context-key array; use `resource in` in the menu/keybinding condition. Refresh on document open, close, and change. Synchronize the editor semantics baseline.

## Testing and Acceptance Criteria

Run `npm run check`. Verify the contributed conditions and recognition against package.json, a sample tree, malformed JSON, and ordinary JSON. Manual VS Code follow-up: switch between those files, edit JSON shape, use split editors, and toggle a tree between source and custom editor.

## Risks and Rollback

Recognition follows the existing heuristic, so invalid tree JSON in source is hidden until valid again. Revert context tracking and contribution conditions to roll back.

## Verification Results

`npm run check` and `git diff --check` passed. Existing detector checks passed for package.json (hidden), sample/workdir/hero.json (shown), ordinary JSON (hidden), and malformed JSON (hidden). Menu and F4 conditions match. Live VS Code interaction was not run.
