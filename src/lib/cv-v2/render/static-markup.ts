/**
 * `loadStaticMarkupRenderer` — a react-dom/server that speaks the SAME element
 * dialect as the React in hand.
 *
 * Its own module because TWO server routes need it (the CV PDF via
 * build-cv-html, and the cover-letter PDF) and neither should have to pull the
 * other's render tree into its serverless bundle to get it.
 *
 * ⚠️ WHY IT EXISTS — this fails exclusively in a built Next app:
 *
 *   Next 15 does NOT use the app's own React on the server. It vendors its own
 *   — measured here as react 19.2.0-canary — and webpack resolves `react` in
 *   the app graph to that copy, regardless of `react: ^18.3.1` in package.json.
 *   Meanwhile `webpackIgnore` hands the specifier to the Node runtime, which
 *   resolves react-dom/server from node_modules: the real 18.3.1.
 *
 *   React 18 tags elements `Symbol.for('react.element')`; React 19 tags them
 *   `Symbol.for('react.transitional.element')`. So React 19 builds the tree and
 *   an 18 renderer refuses it, element by element:
 *     "Objects are not valid as a React child (found: object with keys
 *      {$$typeof, type, key, ref, props})"
 *
 *   Invisible locally — a plain tsx script has one React (18) on both sides and
 *   renders perfectly. It is not a build error either. It surfaces on the first
 *   real production render, as a 500 whose body carries that message. The
 *   cover-letter export shipped with the unpatched specifier and did exactly
 *   that: every «تحميل PDF» click failed, and the panel printed the React error
 *   verbatim because the route returns it as `detail`.
 *
 * The fix does not guess a version. It ASKS the React in hand which element
 * symbol it stamps, and picks the renderer that speaks the same dialect — so a
 * future Next that vendors React 20, or a plain Node script on React 18, both
 * keep working with no edit here.
 *
 * Any route that calls this MUST also appear in next.config.ts's
 * `outputFileTracingIncludes` with CV_RENDER_TRACED_FILES: an import the
 * bundler cannot see is equally invisible to the file tracer, so the vendored
 * react-dom (and the react it requires) would not be deployed with the
 * function.
 */

import React from 'react';

export async function loadStaticMarkupRenderer(): Promise<{
  renderToStaticMarkup: (el: React.ReactElement) => string;
}> {
  const probe = React.createElement('div', null) as unknown as { $$typeof?: symbol };
  const isTransitional = probe.$$typeof === Symbol.for('react.transitional.element');

  // Computed, and webpackIgnore'd: Next errors out on any statically visible
  // `react-dom/server` in the app graph ("You're importing a component that
  // imports react-dom/server"), so it must stay opaque to the bundler.
  // The '.js' is REQUIRED. This is a native ESM import at runtime, and ESM does
  // not do CommonJS extension guessing — a deep path into a package with no
  // matching exports entry must name the file exactly. `require()` of the same
  // path resolves fine, which makes this easy to get wrong.
  const specifier = isTransitional
    ? ['next/dist/compiled/react-dom', 'server.node.js'].join('/')
    : ['react-dom', 'server'].join('/');

  const mod = (await import(/* webpackIgnore: true */ /* turbopackIgnore: true */ specifier)) as {
    renderToStaticMarkup?: (el: React.ReactElement) => string;
    default?: { renderToStaticMarkup?: (el: React.ReactElement) => string };
  };
  // Next's vendored build is CJS; depending on the interop path the exports can
  // arrive on the namespace or under `default`.
  const fn = mod.renderToStaticMarkup || mod.default?.renderToStaticMarkup;
  if (!fn) {
    throw new Error(`${specifier} exposed no renderToStaticMarkup`);
  }
  return { renderToStaticMarkup: fn };
}
