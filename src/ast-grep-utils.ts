/**
 * AST-Grep Utilities (package-local)
 *
 * Helpers for language mapping, edit application, and result formatting.
 */

import * as fs from "node:fs";
import * as path from "node:path";

/**
 * Map a file path to an ast-grep Lang enum value.
 * Returns undefined if no matching language.
 */
export function getAstGrepLang(filePath: string): string | undefined {
  const ext = path.extname(filePath).toLowerCase();
  const map: Record<string, string> = {
    ".ts": "TypeScript",
    ".tsx": "Tsx",
    ".js": "JavaScript",
    ".jsx": "Tsx",
    ".mjs": "JavaScript",
    ".cjs": "JavaScript",
    ".mts": "TypeScript",
    ".cts": "TypeScript",
  };
  return map[ext];
}

/**
 * Get a human-readable language name from an ast-grep Lang string.
 */
export function langName(lang: string): string {
  return lang.toLowerCase();
}

/**
 * Apply a list of ast-grep Edit objects to a source string.
 * Returns the modified string.
 */
export interface AstGrepEdit {
  startPos: number;
  endPos: number;
  insertedText: string;
}

/**
 * Apply edits right-to-left so earlier positions stay valid.
 *
 * Throws if any two edits overlap: overlapping ranges would shift
 * positions mid-apply and corrupt the file, so callers must not proceed.
 */
export function applyEdits(source: string, edits: AstGrepEdit[]): string {
  const sorted = [...edits].sort((a, b) => b.startPos - a.startPos);
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1];
    const cur = sorted[i];
    if (prev.startPos < cur.endPos && cur.startPos < prev.endPos) {
      throw new Error(
        `Overlapping edits: ${cur.startPos}-${cur.endPos} overlaps ${prev.startPos}-${prev.endPos}`,
      );
    }
  }
  let result = source;
  for (const edit of sorted) {
    result =
      result.substring(0, edit.startPos) +
      edit.insertedText +
      result.substring(edit.endPos);
  }
  return result;
}

/**
 * Read a file, apply edits, and write it back.
 */
export function applyEditsToFile(filePath: string, edits: AstGrepEdit[]): void {
  const content = fs.readFileSync(filePath, "utf-8");
  const result = applyEdits(content, edits);
  fs.writeFileSync(filePath, result, "utf-8");
}
