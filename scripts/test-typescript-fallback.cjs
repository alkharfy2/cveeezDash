// Offline fallback for environments where esbuild cannot spawn.
const { registerHooks } = require('node:module');
const { readFileSync, existsSync } = require('node:fs');
const { fileURLToPath, pathToFileURL } = require('node:url');
const { resolve } = require('node:path');
const ts = require('typescript');
registerHooks({
  resolve(specifier, context, nextResolve) {
    let candidate;
    if (specifier.startsWith('@/')) candidate = resolve(process.cwd(), 'src', specifier.slice(2));
    else if (specifier.startsWith('.') && context.parentURL?.startsWith('file:')) candidate = fileURLToPath(new URL(specifier, context.parentURL));
    if (candidate) for (const suffix of ['', '.ts', '.tsx', '/index.ts', '/index.tsx']) {
      const path = candidate + suffix;
      if (/\.tsx?$/.test(path) && existsSync(path)) return { url: pathToFileURL(path).href, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url.startsWith('file:') && /\.tsx?$/.test(url)) return {
      format: 'commonjs', shortCircuit: true,
      source: ts.transpileModule(readFileSync(fileURLToPath(url), 'utf8'), { fileName: fileURLToPath(url), compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText,
    };
    return nextLoad(url, context);
  },
});
require(resolve(process.argv[2]));
