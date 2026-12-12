import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { NextRequest, NextResponse } from 'next/server';

/** Private environment and explicit dependency fakes: routes cannot reach credentials or live services. */
export function loadStage5bRoute(path: string, mocks: Record<string, unknown>, env: Record<string, string | undefined> = {},
  fallback?: (id: string) => unknown) {
  const exports: Record<string, (req: NextRequest) => Promise<NextResponse>> = {};
  const compiled = ts.transpileModule(readFileSync(path, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  runInNewContext(compiled, { exports, process: { env }, Buffer, Date, URL, setTimeout, clearTimeout,
    console: { log() {}, warn() {}, error() {} }, require(id: string) {
      if (id === 'next/server') return { NextRequest, NextResponse };
      if (id in mocks) return mocks[id];
      if (fallback) return fallback(id);
      assert.fail(`Unexpected route dependency ${id}`);
    } });
  return exports;
}
