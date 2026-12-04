import { normalizePdfText, PDF_BIDI_CONTROLS, popplerProseLine, reverseNumericRange } from './pdf-text';

interface Letter { value: string; id: number }
interface Word { letters: Letter[]; direction: 'r' | 'l' | 'n' }
export interface TextView { letters: Letter[]; breaks: Set<number>; line: number; numeric?: boolean; numericSource?: string; glueAnchors?: string[] }
export interface Occurrence { ids: number[]; score: number }
const arabic = /(?=\p{Script=Arabic})\p{L}/u;

/** Shared directional-run ordering for compact gate views and readable input
 * views. Never reverse letters or the words of a Latin run. */
function directionalOrders<T extends { direction: 'r' | 'l' | 'n' }>(words: T[], raw: string,
  numeric = true): { words: T[]; numeric?: boolean }[] {
  const runs: T[][] = [];
  for (const word of words) {
    if (runs.at(-1)?.[0].direction === word.direction) runs[runs.length - 1].push(word);
    else runs.push([word]);
  }
  const orders: { words: T[]; numeric?: boolean }[] = [{ words }];
  const rtl = words.some(w => w.direction === 'r');
  if (rtl) orders.push({ words: [...runs].reverse().flat() });
  if (numeric && rtl && runs.some(run => run[0].direction === 'n' && run.length > 1)) {
    const numbers = runs.map(run => run[0].direction === 'n' ? [...run].reverse() : run);
    orders.push({ words: numbers.flat(), numeric: true }, { words: [...numbers].reverse().flat(), numeric: true });
  }
  if (/\)[a-z\d]+\(/iu.test(raw)) {
    // Parenthesised items are separate runs, unlike the single "Power BI" run.
    const listed = runs.map(run => run[0].direction === 'l' && run.length > 1 ? [...run].reverse() : run);
    orders.push({ words: listed.flat() }, { words: [...listed].reverse().flat() });
  }
  return orders;
}

/** Alternatives of ONE Poppler source line, with punctuation and whole source
 * words intact. Unlike the output gate these must not compact letters or split
 * a glued identifier to obtain a match. Explicit RTL embedding is required to
 * reverse a letters-free range; an ordinary LTR date remains unchanged. */
export function popplerLineReadings(raw: string): string[] {
  const text = popplerProseLine(raw);
  const tokens = text.split(/\s+/u).filter(Boolean);
  const directions: (Word['direction'] | undefined)[] = tokens.map(token => {
    const clean = normalizePdfText(token);
    return !clean ? undefined : arabic.test(clean) ? 'r' : /^\p{N}+$/u.test(clean) ? 'n' : 'l';
  });
  // Neutral separators retain their surrounding run, as in the compact gate
  // (which folds them away). A comma must not invent another directional run.
  let direction: Word['direction'] = directions.find(d => d !== undefined) ?? 'l';
  const words = tokens.map((text, i) => { direction = directions[i] ?? direction; return { text, direction }; });
  // The gate's numeric-duration moves require independent pdf.js proof. Input
  // provenance enables only the explicit, complete RTL range below.
  const readings = directionalOrders(words, raw, false).map(order => order.words.map(w => w.text).join(' '));
  if (/\u202b/u.test(raw) && /^\s*\p{N}+(?:[/,]\p{N}+)*(?:\s*[-‐-―−]\s*\p{N}+(?:[/,]\p{N}+)*)+\s*$/u.test(text)) {
    const range = reverseNumericRange(text);
    if (range) readings.push(range);
  }
  return [...new Set(readings)];
}

/** Poppler's default output is logical inside directional runs, but may emit the
 * runs in physical order. Keep identities while reversing RUNS, never Latin words
 * or letters. Line boundaries remain fixed, including when a paragraph wraps. */
export function popplerViews(lines: string[]) {
  let next = 0;
  const views: TextView[][] = [], original: Letter[] = [];
  for (const [line, raw] of lines.entries()) {
    const clean = normalizePdfText(raw.replace(PDF_BIDI_CONTROLS, ''));
    const words: Word[] = clean.split(' ').filter(Boolean).flatMap(word => {
      // A punctuation-bearing tool is atomic, including its leading dot.
      const parts = /^(?:c\+\+|c#|f#|a\+|\.net|asp\.net|node\.js|b2b\ue000)$/u.test(word) ? [word]
        : word.match(/(?:(?=\p{Script=Arabic})\p{L})+|\p{Script=Latin}+|\p{N}+(?:[/,]\p{N}+)*|\p{L}+|[^\p{L}\p{N}]+/gu) ?? [];
      return parts.map(part => ({ letters: [...part.replace(/[/,]/g, '')].map(value => ({value, id: next++})),
        direction: arabic.test(part) ? 'r' as const : /^\p{N}+(?:[/,]\p{N}+)*$/u.test(part) ? 'n' as const : 'l' as const }));
    });
    const make = (ordered: Word[]): TextView => {
      let at = 0;
      const breaks = new Set([0]);
      for (const w of ordered) { at += w.letters.length; breaks.add(at); }
      return {letters: ordered.flatMap(w => w.letters), breaks, line};
    };
    const variants = directionalOrders(words, raw).map(order => {
      const view = make(order.words);
      if (!order.numeric) return view;
      const numericSource = normalizePdfText(raw.replace(/(?<=\p{Script=Arabic})[\u202a\u202b\u202d\u202e\u2066-\u2068]+[ \t]*(?=\p{N})/gu, '')
        .replace(PDF_BIDI_CONTROLS, ''));
      const glueAnchors = [...raw.matchAll(/((?:(?=\p{Script=Arabic})\p{L})+)(?=[\u202c\u2069])/gu)].map(m => normalizePdfText(m[1]));
      return {...view, numeric: true, numericSource, glueAnchors};
    });
    original.push(...variants[0].letters);
    views.push(variants.filter((v, i, all) => all.findIndex(a => a.letters.map(c => c.id).join(',') === v.letters.map(c => c.id).join(',')) === i));
  }
  return { views, original };
}

/** Find whole approved strings across physical wraps. Prefix pruning avoids a
 * Cartesian product of line variants. Every matched character retains one owner. */
export function occurrences(views: TextView[][], needles: string[], numericProof = false, glued: string[] = []): Occurrence[] {
  const found: Occurrence[] = [];
  for (const needle of new Set(needles.filter(Boolean))) {
    const walk = (line: number, offset: number, matched: number, ids: number[], score: number, first: boolean) => {
      if (line >= views.length) return;
      if (!views[line][0].letters.length) { walk(line + 1, 0, matched, ids, score, first); return; }
      for (const view of views[line]) {
        if (view.numeric && (!numericProof || !first)) continue;
        if (view.numeric && glued.some(value => !view.numericSource?.includes(value)
          && !view.glueAnchors?.includes(value.replace(/\d+$/u, '')))) continue;
        let at = offset, n = matched;
        while (at < view.letters.length && n < needle.length && view.letters[at].value === needle[n]) { at++; n++; }
        if (n === matched) continue;
        const taken = [...ids, ...view.letters.slice(offset, at).map(c => c.id)];
        const rank = score + (first && offset === 0 ? 10 : 0) + (first && view.breaks.has(offset) ? 2 : 0);
        if (n === needle.length) found.push({ids: taken, score: rank + (at === view.letters.length ? 10 : 0) + (view.breaks.has(at) ? 2 : 0) - (first ? 0 : 1)});
        else if (at === view.letters.length && !view.numeric) walk(line + 1, 0, n, taken, rank, false);
      }
    };
    for (let line = 0; line < views.length; line++) for (let at = 0; at < (views[line][0]?.letters.length ?? 0); at++)
      walk(line, at, 0, [], 0, true);
  }
  return found.sort((a,b) => b.score - a.score).filter((v,i,all) => all.findIndex(a => a.ids.join(',') === v.ids.join(',')) === i);
}

/** Allocate constrained occurrences first, backtracking only when overlaps demand
 * it. This prevents a phrase or substring from stealing another field's ink. */
export function allocate(required: { text: string; candidates: Occurrence[] }[]) {
  const used = new Set<number>(), matched = new Set<number>();
  const chosen = new Map<number, Occurrence>();
  const failedStates = new Set<string>();
  const search = (pending: number[]): boolean => {
    if (!pending.length) return true;
    const state = `${pending.join(',')}|${[...used].sort((a,b)=>a-b).join(',')}`;
    if (failedStates.has(state)) return false;
    const options = pending.map(index => ({index, candidates: required[index].candidates.filter(c => c.ids.every(id => !used.has(id)))}))
      .sort((a,b) => a.candidates.length - b.candidates.length || required[b.index].text.length - required[a.index].text.length);
    const {index, candidates} = options[0];
    if (!candidates.length) {failedStates.add(state);return false;}
    for (const c of candidates) {
      c.ids.forEach(id => used.add(id)); matched.add(index); chosen.set(index, c);
      if (search(pending.filter(i => i !== index))) return true;
      c.ids.forEach(id => used.delete(id)); matched.delete(index); chosen.delete(index);
    }
    failedStates.add(state);return false;
  };
  // Report useful partial diagnostics when a required phrase really is absent.
  const groups = new Map<string,number[]>();
  required.forEach((field,i) => {if (field.candidates.length) groups.set(field.text,[...(groups.get(field.text) ?? []),i]);});
  const possible = [...groups.values()].flatMap(indices => {
    // Repeated absent occurrences must not cause factorial allocation attempts.
    // Even with overlaps, this inventory bound can only exclude impossible copies.
    const candidates = required[indices[0]].candidates;
    const size = Math.min(...candidates.map(c=>c.ids.length));
    const inventory = new Set(candidates.flatMap(c=>c.ids)).size;
    return size ? indices.slice(0,Math.floor(inventory/size)) : indices;
  });
  if (!search(possible)) for (const i of possible.sort((a,b) => required[a].candidates.length - required[b].candidates.length)) {
    const c = required[i].candidates.find(c => c.ids.every(id => !used.has(id)));
    if (c) { c.ids.forEach(id => used.add(id)); matched.add(i); chosen.set(i, c); }
  }
  return {used, matched, chosen};
}

