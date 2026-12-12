/**
 * AST-Grep Tools Extension for Pi
 *
 * Registers structural code search and replace tools:
 * - ast_grep_search: Find code patterns using AST matching
 * - ast_grep_replace: Find and replace code patterns using AST matching
 *
 * Uses @ast-grep/napi for fast native AST parsing.
 *
 * Package status command:
 * - /ast-grep-status: show package name, version, source path, and status
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { findInFiles, Lang } from "@ast-grep/napi";
import type {
  ExtensionAPI,
  ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import {
  applyEditsToFile,
  getAstGrepLang,
  langName,
} from "./ast-grep-utils.js";
import { normalizePath } from "./path-utils.js";

// ── Package metadata ──────────────────────────────────────────────────

interface PackageMetadata {
  name: string;
  version: string;
  packageRoot: string;
  sourcePath: string;
}

const sourcePath = fileURLToPath(import.meta.url);
const packageRoot = path.resolve(path.dirname(sourcePath), "..");
let cachedPackageMetadata: PackageMetadata | null = null;

function getPackageMetadata(): PackageMetadata {
  if (cachedPackageMetadata) return cachedPackageMetadata;

  let name = "pi-ast-grep-tools";
  let version = "0.1.0";

  try {
    const packageJson = JSON.parse(
      fs.readFileSync(path.join(packageRoot, "package.json"), "utf8"),
    ) as { name?: string; version?: string };
    name = packageJson.name ?? name;
    version = packageJson.version ?? version;
  } catch {
    // Best-effort metadata only.
  }

  cachedPackageMetadata = { name, version, packageRoot, sourcePath };
  return cachedPackageMetadata;
}

// ── Output caps and language helpers ───────────────────────────────────

const DEFAULT_MATCH_LIMIT = 50;
const DEFAULT_MAX_CHARS = 6000;
const DEFAULT_REPLACE_REPORT_FILE_LIMIT = 50;

function normalizeLimit(value: number | undefined, fallback: number): number {
  return value === undefined ? fallback : Math.max(0, Math.floor(value));
}

function normalizeMaxChars(value: number | undefined): number {
  return value === undefined
    ? DEFAULT_MAX_CHARS
    : Math.max(0, Math.floor(value));
}

function capText(
  text: string,
  maxChars: number,
  recoveryHint: string,
): {
  text: string;
  cappedByChars: boolean;
} {
  if (maxChars === 0 || text.length <= maxChars) {
    return { text, cappedByChars: false };
  }

  const marker = `\n\n... output truncated to ${maxChars} chars. ${recoveryHint}`;
  const suffix = marker.length > maxChars ? marker.slice(0, maxChars) : marker;
  const keep = Math.max(0, maxChars - suffix.length);
  return {
    text: `${text.slice(0, keep).trimEnd()}${suffix}`,
    cappedByChars: true,
  };
}

function capStringDetailsByChars(items: string[], maxChars: number): string[] {
  if (maxChars === 0) return items;
  const capped: string[] = [];
  for (const item of items) {
    const next = [...capped, item];
    if (JSON.stringify(next).length > maxChars) break;
    capped.push(item);
  }
  return capped;
}

function resolveLang(filePath: string): Lang | null {
  const langStr = getAstGrepLang(filePath);
  if (!langStr) return null;
  return (Lang as Record<string, Lang>)[langStr] ?? null;
}

function formatMatch(
  node: {
    text(): string;
    range(): {
      start: { line: number; column: number };
      end: { line: number; column: number };
    };
  },
  filePath: string,
  index: number,
): string {
  const range = node.range();
  const startLine = range.start.line + 1;
  const startCol = range.start.column + 1;
  const endLine = range.end.line + 1;
  const endCol = range.end.column + 1;
  const text = node.text().replace(/\s+/g, " ").trim();
  const preview = text.length > 80 ? `${text.substring(0, 80)}...` : text;
  return `${index + 1}. ${filePath}:${startLine}:${startCol}-${endLine}:${endCol}\n   ${preview}`;
}

export function formatSearchReport(
  pattern: string,
  formattedMatches: string[],
  limit = DEFAULT_MATCH_LIMIT,
  maxChars = DEFAULT_MAX_CHARS,
): {
  text: string;
  matches: string[];
  total: number;
  capped: boolean;
  cappedByChars: boolean;
} {
  const normalizedLimit = normalizeLimit(limit, DEFAULT_MATCH_LIMIT);
  const cappedByCount =
    normalizedLimit > 0 && formattedMatches.length > normalizedLimit;
  const display =
    normalizedLimit > 0
      ? formattedMatches.slice(0, normalizedLimit)
      : formattedMatches;
  let text = `Found ${formattedMatches.length} match(es) for "${pattern}":\n\n${display.join("\n\n")}`;
  if (cappedByCount) {
    text += `\n\n... and ${formattedMatches.length - normalizedLimit} more match(es) (use limit:0 for all)`;
  }
  const normalizedMaxChars = normalizeMaxChars(maxChars);
  const cappedText = capText(
    text,
    normalizedMaxChars,
    "Use maxChars:0 or a higher maxChars for raw search output.",
  );
  return {
    text: cappedText.text,
    matches: cappedText.cappedByChars
      ? capStringDetailsByChars(display, normalizedMaxChars)
      : display,
    total: formattedMatches.length,
    capped: cappedByCount || cappedText.cappedByChars,
    cappedByChars: cappedText.cappedByChars,
  };
}

export function formatReplaceReport(
  matchCount: number,
  fileCount: number,
  results: string[],
  modifiedFiles: string[],
  maxReportFiles = DEFAULT_REPLACE_REPORT_FILE_LIMIT,
  maxChars = DEFAULT_MAX_CHARS,
): {
  text: string;
  results: string[];
  modifiedFiles: string[];
  totalModifiedFiles: number;
  capped: boolean;
  cappedByChars: boolean;
  displayModifiedFiles: string[];
} {
  const normalizedLimit = normalizeLimit(
    maxReportFiles,
    DEFAULT_REPLACE_REPORT_FILE_LIMIT,
  );
  const cappedByCount = normalizedLimit > 0 && results.length > normalizedLimit;
  const displayResults =
    normalizedLimit > 0 ? results.slice(0, normalizedLimit) : results;
  const displayModifiedFiles =
    normalizedLimit > 0
      ? modifiedFiles.slice(0, normalizedLimit)
      : modifiedFiles;
  const lines = [
    `Replaced ${matchCount} match(es) in ${fileCount} file(s):`,
    "",
    displayResults.join("\n"),
  ];
  if (cappedByCount) {
    lines.push(
      `\n... and ${results.length - normalizedLimit} more modified file report(s) (use maxReportFiles:0 for all)`,
    );
  }
  lines.push(
    "",
    `Modified files (${modifiedFiles.length}${cappedByCount ? `, showing ${displayModifiedFiles.length}` : ""}):`,
    ...displayModifiedFiles.map((file) => `  ${file}`),
  );
  if (cappedByCount) {
    lines.push("  ... use maxReportFiles:0 for the full modified-file list");
  }
  const normalizedMaxChars = normalizeMaxChars(maxChars);
  const cappedText = capText(
    lines.join("\n"),
    normalizedMaxChars,
    "Use maxChars:0 or a higher maxChars for the full replace report.",
  );
  return {
    text: cappedText.text,
    results: cappedText.cappedByChars
      ? capStringDetailsByChars(displayResults, normalizedMaxChars)
      : displayResults,
    modifiedFiles,
    displayModifiedFiles: cappedText.cappedByChars
      ? capStringDetailsByChars(displayModifiedFiles, normalizedMaxChars)
      : displayModifiedFiles,
    totalModifiedFiles: modifiedFiles.length,
    capped: cappedByCount || cappedText.cappedByChars,
    cappedByChars: cappedText.cappedByChars,
  };
}

// ── Shared helpers (exported for testability) ─────────────────────────
export function resolveSearchPaths(paths: string[], cwd: string): string[] {
  return paths.length > 0 ? paths.map((p) => path.resolve(cwd, p)) : [cwd];
}

export function detectLanguage(
  searchPaths: string[],
  explicitLanguage?: string,
): Lang {
  return detectLanguageFromFiles(
    collectSourceFiles(searchPaths),
    explicitLanguage,
  );
}

/**
 * Resolve the language from an already-collected file list, so callers that
 * walk the tree once do not pay for a second traversal.
 */
export function detectLanguageFromFiles(
  filePaths: string[],
  explicitLanguage?: string,
): Lang {
  if (explicitLanguage) {
    const lang = (Lang as Record<string, Lang>)[explicitLanguage] ?? null;
    if (lang) return lang;
  }

  for (const file of filePaths) {
    const lang = resolveLang(file);
    if (lang) return lang;
  }

  throw new Error(
    "No supported language detected in search paths. ast-grep supports: TypeScript, JavaScript, TSX.",
  );
}

export function collectSourceFiles(searchPaths: string[]): string[] {
  const filePaths: string[] = [];
  const visitedDirs = new Set<string>();

  for (const sp of searchPaths) {
    const stat = fs.statSync(sp);
    if (stat.isFile()) {
      filePaths.push(sp);
    } else {
      collectDir(sp, filePaths, visitedDirs);
    }
  }

  return filePaths;
}

function collectDir(
  dir: string,
  out: string[],
  visitedDirs: Set<string>,
): void {
  let realDir: string;
  try {
    realDir = fs.realpathSync(dir);
  } catch {
    return; // Broken symlink or directory removed mid-scan: skip.
  }
  if (visitedDirs.has(realDir)) {
    return; // Already walked (e.g. directory symlink cycle).
  }
  visitedDirs.add(realDir);

  let entries: string[];
  try {
    entries = fs.readdirSync(dir);
  } catch {
    return; // Unreadable directory: skip it rather than fail the whole search.
  }
  for (const entry of entries) {
    const full = path.join(dir, entry);
    let s: fs.Stats;
    try {
      s = fs.statSync(full);
    } catch {
      continue; // Broken symlink or entry removed mid-scan: skip.
    }
    if (s.isDirectory()) {
      if (entry !== "node_modules" && entry !== ".git") {
        collectDir(full, out, visitedDirs);
      }
    } else if (getAstGrepLang(full)) {
      out.push(full);
    }
  }
}

// ── Extension ──────────────────────────────────────────────────────────

export default function astGrepToolsExtension(pi: ExtensionAPI) {
  function sendVisibleMessage(
    content: string,
    details?: Record<string, unknown>,
  ) {
    pi.sendMessage({
      customType: "ast-grep-status",
      content,
      details,
      display: true,
    });
  }

  // ── Status command ──────────────────────────────────────────────────

  pi.registerCommand("ast-grep-status", {
    description: "Show ast-grep-tools package status",
    handler: async (_args, _ctx: ExtensionContext) => {
      const metadata = getPackageMetadata();
      sendVisibleMessage(
        [
          `${metadata.name} v${metadata.version}`,
          `source: ${metadata.sourcePath}`,
          `supported: TypeScript, JavaScript, TSX`,
        ].join("\n"),
        {
          packageName: metadata.name,
          version: metadata.version,
          sourcePath: metadata.sourcePath,
          packageRoot: metadata.packageRoot,
        },
      );
    },
  });

  // ── Search tool ─────────────────────────────────────────────────────

  pi.registerTool({
    name: "ast_grep_search",
    label: "AST Grep Search",
    description:
      "Search for code patterns using AST (abstract syntax tree) matching. More precise than text search. Supports TypeScript, JavaScript, TSX. Pattern syntax is language-specific AST pattern syntax (e.g. `console.log($A)` matches any console.log call).",
    promptSnippet: "Use ast_grep_search to find structural code patterns.",
    promptGuidelines: [
      "Use ast_grep_search when you need structural code matching that text search (grep) cannot reliably find.",
      "Use ast_grep_search for language-specific patterns like function calls, imports, or class definitions.",
      "Start with a narrow path. Broad patterns across entire repos can produce excessive output. Results are capped at 50 by default.",
    ],
    parameters: Type.Object({
      pattern: Type.String({
        description:
          "AST pattern to match (e.g. 'console.log($A)', 'function $NAME() { }')",
      }),
      paths: Type.Array(Type.String(), {
        description:
          "File or directory paths to search (defaults to current directory if empty)",
        default: [],
      }),
      language: Type.Optional(
        Type.String({
          description:
            "Language override: TypeScript, JavaScript, or Tsx. Auto-detected from file extensions if not specified.",
        }),
      ),
      limit: Type.Optional(
        Type.Number({
          description: "Maximum matches to return (0 = unlimited)",
          default: DEFAULT_MATCH_LIMIT,
        }),
      ),
      maxChars: Type.Optional(
        Type.Number({
          description: "Maximum characters in the text output (0 = unlimited)",
          default: DEFAULT_MAX_CHARS,
        }),
      ),
    }),
    async execute(
      _toolCallId: string,
      params: {
        pattern: string;
        paths: string[];
        language?: string;
        limit?: number;
        maxChars?: number;
      },
      _signal: AbortSignal,
      // biome-ignore lint/suspicious/noExplicitAny: Pi's ToolDefinition requires any for the onUpdate callback; unknown is not assignable here.
      _onUpdate: ((partialResult: any) => void) | undefined,
      ctx: ExtensionContext,
    ): Promise<{
      content: Array<{ type: "text"; text: string }>;
      details: Record<string, unknown>;
    }> {
      if (params.pattern.trim() === "") {
        return {
          content: [
            {
              type: "text",
              text: "Pattern must be a non-empty string.",
            },
          ],
          details: { error: "invalid-pattern" },
        };
      }

      const searchPaths = resolveSearchPaths(params.paths, ctx.cwd);
      const missing = searchPaths.filter((p) => !fs.existsSync(p));
      if (missing.length > 0) {
        return {
          content: [
            {
              type: "text",
              text: `Search path(s) not found: ${missing.join(", ")}`,
            },
          ],
          details: { error: "path-not-found", missing },
        };
      }
      const filePaths = collectSourceFiles(searchPaths);

      if (filePaths.length === 0) {
        return {
          content: [
            {
              type: "text",
              text: "No supported source files found in search paths.",
            },
          ],
          details: {},
        };
      }
      const lang = detectLanguageFromFiles(filePaths, params.language);

      const results: string[] = [];
      let matchCount = 0;

      await findInFiles(
        lang,
        {
          paths: filePaths,
          matcher: { rule: { pattern: params.pattern } },
        },
        (_err, nodes) => {
          for (const node of nodes) {
            const file = node.getRoot().filename() ?? "unknown";
            results.push(formatMatch(node, file, matchCount));
            matchCount++;
          }
        },
      );

      if (matchCount === 0) {
        return {
          content: [
            {
              type: "text",
              text: `No matches found for pattern "${params.pattern}" in ${langName(lang)} files.`,
            },
          ],
          details: { count: 0, matches: [] },
        };
      }

      const report = formatSearchReport(
        params.pattern,
        results,
        params.limit,
        params.maxChars,
      );

      return {
        content: [{ type: "text", text: report.text }],
        details: {
          count: matchCount,
          matches: report.matches,
          total: report.total,
          capped: report.capped,
          cappedByChars: report.cappedByChars,
        },
      };
    },
  });

  // ── Replace tool ────────────────────────────────────────────────────

  pi.registerTool({
    name: "ast_grep_replace",
    label: "AST Grep Replace",
    description:
      "Find and replace code patterns using AST matching. SAFER than text replace because it respects syntax boundaries. APPLIES changes to files.",
    promptSnippet:
      "Use ast_grep_replace for safe structural code replacements.",
    promptGuidelines: [
      "Use ast_grep_replace instead of plain text replace when changing code patterns across multiple files to avoid syntax boundary violations.",
      "Use ast_grep_replace when the replacement must respect AST structure (e.g., renaming variables, wrapping expressions).",
      "Replace reports and modified-file lists are capped at 50 files and 6000 characters by default. Use maxReportFiles:0 and/or maxChars:0 for full reports.",
    ],
    parameters: Type.Object({
      pattern: Type.String({
        description: "AST pattern to match",
      }),
      replacement: Type.String({
        description:
          "Replacement text (can use $CAPTURE for captured variables)",
      }),
      paths: Type.Array(Type.String(), {
        description: "File or directory paths to search/replace",
        default: [],
      }),
      language: Type.Optional(
        Type.String({
          description: "Language override: TypeScript, JavaScript, or Tsx",
        }),
      ),
      maxReportFiles: Type.Optional(
        Type.Number({
          description:
            "Maximum modified-file report entries to return (0 = unlimited)",
          default: DEFAULT_REPLACE_REPORT_FILE_LIMIT,
        }),
      ),
      maxChars: Type.Optional(
        Type.Number({
          description:
            "Maximum characters in the replace report (0 = unlimited)",
          default: DEFAULT_MAX_CHARS,
        }),
      ),
    }),
    async execute(
      _toolCallId: string,
      params: {
        pattern: string;
        replacement: string;
        paths: string[];
        language?: string;
        maxReportFiles?: number;
        maxChars?: number;
      },
      _signal: AbortSignal,
      // biome-ignore lint/suspicious/noExplicitAny: Pi's ToolDefinition requires any for the onUpdate callback; unknown is not assignable here.
      _onUpdate: ((partialResult: any) => void) | undefined,
      ctx: ExtensionContext,
    ): Promise<{
      content: Array<{ type: "text"; text: string }>;
      details: Record<string, unknown>;
    }> {
      if (params.pattern.trim() === "") {
        return {
          content: [
            {
              type: "text",
              text: "Pattern must be a non-empty string.",
            },
          ],
          details: { error: "invalid-pattern" },
        };
      }

      const searchPaths = resolveSearchPaths(params.paths, ctx.cwd);
      const missing = searchPaths.filter((p) => !fs.existsSync(p));
      if (missing.length > 0) {
        return {
          content: [
            {
              type: "text",
              text: `Search path(s) not found: ${missing.join(", ")}`,
            },
          ],
          details: { error: "path-not-found", missing },
        };
      }
      const filePaths = collectSourceFiles(searchPaths);

      if (filePaths.length === 0) {
        return {
          content: [
            {
              type: "text",
              text: "No supported source files found in search paths.",
            },
          ],
          details: {},
        };
      }
      const lang = detectLanguageFromFiles(filePaths, params.language);

      const editsByFile = new Map<
        string,
        Array<{
          startPos: number;
          endPos: number;
          insertedText: string;
        }>
      >();
      let matchCount = 0;

      await findInFiles(
        lang,
        {
          paths: filePaths,
          matcher: { rule: { pattern: params.pattern } },
        },
        (_err, nodes) => {
          for (const node of nodes) {
            const rawFile = node.getRoot().filename() ?? "unknown";
            if (rawFile === "unknown") continue;
            const file = normalizePath(path.resolve(rawFile));
            const edit = node.replace(params.replacement);
            let fileEdits = editsByFile.get(file);
            if (!fileEdits) {
              fileEdits = [];
              editsByFile.set(file, fileEdits);
            }
            fileEdits.push(edit);
            matchCount++;
          }
        },
      );

      if (matchCount === 0) {
        return {
          content: [
            {
              type: "text",
              text: `No matches found for pattern "${params.pattern}".`,
            },
          ],
          details: { count: 0, files: 0 },
        };
      }

      // Apply edits
      const results: string[] = [];
      const modifiedFiles: string[] = [];
      for (const [file, edits] of editsByFile) {
        try {
          applyEditsToFile(file, edits);
          results.push(`  ✓ ${file} (${edits.length} replacement(s))`);
          modifiedFiles.push(file);
        } catch (err) {
          results.push(
            `  ✗ ${file}: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
      const report = formatReplaceReport(
        matchCount,
        editsByFile.size,
        results,
        modifiedFiles,
        params.maxReportFiles,
        params.maxChars,
      );
      return {
        content: [{ type: "text", text: report.text }],
        details: {
          count: matchCount,
          files: editsByFile.size,
          results: report.results,
          modifiedFiles: report.modifiedFiles,
          displayModifiedFiles: report.displayModifiedFiles,
          totalModifiedFiles: report.totalModifiedFiles,
          capped: report.capped,
          cappedByChars: report.cappedByChars,
        },
      };
    },
  });
}
