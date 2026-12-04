import type { Clause } from './types';
import { normalizeVerbatim, verbatimMatcher, type VerbatimDiagnostics, type VerbatimReason } from './verbatim';

export interface VerbatimGroup { anchors: (string | null)[]; ids: (string | null)[] }

/** Grouping is independent of model row order. Extended spans need unique anchors and
 * cannot cross another item's anchors. Detached columns with multiple rows stay ambiguous. */
export function verifyClauseGroups(source: string, pdf: boolean, clauses: Clause[], groups: VerbatimGroup[],
  diagnostics: VerbatimDiagnostics): void {
  if (!groups.length) return;
  const byId = new Map(clauses.map(c => [c.id, c]));
  // A semicolon between delimited records is a row boundary even when PDF
  // extraction put both records on one physical line.
  const lines = source.split(/\r?\n|[;；](?=[^\r\n]*(?:\|| [–—] ))/u).filter(line => line.trim());
  const lineMatchers = lines.map(line => verbatimMatcher(line, true, pdf ? line : ''));
  const windows = new Map<number, ReturnType<typeof verbatimMatcher>>();
  const clause = (id: string | null) => id ? byId.get(id) : undefined;
  const companions = (group: VerbatimGroup, c: Clause) => group.anchors.filter(id => id !== c.id)
    .flatMap(id => clause(id)?.text ?? []);
  const inLine = (group: VerbatimGroup, c: Clause, line: number) =>
    lineMatchers[line](c.text, c.kind, companions(group, c)).verbatim === true;
  const hits = new Map<string, number[]>();
  for (const group of groups) for (const id of group.anchors) {
    const c = clause(id);
    if (c) hits.set(c.id, lines.flatMap((_, i) => inLine(group, c, i) ? [i] : []));
  }
  // Repeated job titles are common. A unique company/date can identify the row instead;
  // another occurrence of the same title is not evidence of a conflicting row.
  const primary = (group: VerbatimGroup) => {
    const candidates = group.anchors.flatMap(id => clause(id) ?? []);
    return candidates.find(c => hits.get(c.id)!.length === 1) ?? candidates[0];
  };
  const positions = groups.flatMap(group => {
    const c = primary(group), found = c ? hits.get(c.id)! : [];
    return found.length === 1 ? [{ group, line: found[0] }] : [];
  }).sort((a, b) => a.line - b.line);
  const owner = (line: number) => positions.filter(p => p.line <= line).at(-1)?.group;
  // These boundaries come from the source, including records omitted by the
  // model. Requiring a date and three delimited fields avoids treating ordinary
  // wrapped titles or distant unique anchors as another record.
  const sourceRows = lines.flatMap((line, i) => line.split(/\||\t| {2,}| [–—] /u).filter(s => s.trim()).length >= 3
    && /(?:19|20|21)\d{2}/u.test(normalizeVerbatim(line)) ? [i] : []);
  const mark = (group: VerbatimGroup, reason: VerbatimReason, failed: boolean) => {
    for (const id of group.ids) {
      const c = clause(id);
      if (!c) continue;
      if (failed) c.verbatim = false;
      const reasons = diagnostics[c.id] ??= [];
      if (!reasons.includes(reason)) reasons.push(reason);
    }
  };
  for (const group of groups) {
    const required = group.anchors.flatMap(id => clause(id) ?? []), anchor = primary(group);
    if (!anchor || required.some(c => c.verbatim !== true)) { mark(group, 'anchor_unverified', true); continue; }
    const others = groups.filter(other => other !== group);
    const rowConflict = group.anchors.some((id, slot) => {
      const own = clause(id);
      if (!own || own === anchor) return false;
      return others.some(other => {
        const peer = clause(other.anchors[slot] ?? null);
        if (!peer || normalizeVerbatim(peer.text) === normalizeVerbatim(own.text)) return false;
        // Original protection: a row explicitly pairs this title with a different company's/date's value.
        if (lines.some((_, i) => inLine(group, anchor, i) && !inLine(group, own, i) && inLine(other, peer, i))) return true;
        // Also catch swaps between compact multi-line rows, even inside six lines.
        const ownHits = hits.get(own.id)!, peerHits = hits.get(peer.id)!;
        return ownHits.length === 1 && peerHits.length === 1
          && owner(ownHits[0]) === other && owner(peerHits[0]) === group;
      });
    });
    const locations = required.map(c => hits.get(c.id)!);
    const unique = locations.every(found => found.length === 1);
    const indexes = locations.flat(), low = Math.min(...indexes), high = Math.max(...indexes);
    const anchorHits = hits.get(anchor.id)!;
    const sourceConflict = sourceRows.some(i => anchorHits.length === 1 && anchorHits[0] === i
      && locations.some(found => found.length && !found.includes(i)));
    const crossedRow = unique && others.some(other => {
      const c = primary(other);
      return c && normalizeVerbatim(c.text) !== normalizeVerbatim(anchor.text)
        && hits.get(c.id)!.some(line => line >= low && line <= high);
    });
    if (rowConflict || crossedRow || sourceConflict) { mark(group, 'conflicting_row', true); continue; }
    // Responsibilities/notes/locations must occur within this source record,
    // not merely somewhere in the document. Keep all the text of a line wrap.
    if (Number.isFinite(low)) {
      const pivot = anchorHits.length === 1 ? anchorHits[0] : low;
      const recordLocations = locations.filter(found => found.length).map(found =>
        found.reduce((best, line) => Math.abs(line - pivot) < Math.abs(best - pivot) ? line : best));
      const recordLow = Math.min(...recordLocations), recordHigh = Math.max(...recordLocations);
      const next = Math.min(lines.length, ...positions.filter(p => p.group !== group && p.line > recordHigh).map(p => p.line),
        ...sourceRows.filter(line => line > recordHigh));
      const window = lines.slice(recordLow, next).join('\n');
      const check = verbatimMatcher(window, true, pdf ? window : '');
      for (const id of group.ids.filter(id => !group.anchors.includes(id))) {
        const c = clause(id);
        if (c?.verbatim === true && check(c.text, c.kind, companions(group, c)).verbatim !== true) {
          c.verbatim = false;
          (diagnostics[c.id] ??= []).push('conflicting_row');
        }
      }
    }
    const together = locations.every(found => found.length) ? lines.some((_, start) =>
      locations.every(found => found.some(line => line >= start && line < start + 6))) : lines.some((_, start) => {
      let match = windows.get(start);
      if (!match) {
        const window = lines.slice(start, start + 6).join('\n');
        match = verbatimMatcher(window, true, pdf ? window : ''); windows.set(start, match);
      }
      return required.every(c => match!(c.text, c.kind, companions(group, c)).verbatim === true);
    });
    if (together) continue;
    const peerInside = unique && others.some(other => other.anchors.some(id => {
      const c = clause(id);
      return c && !required.some(own => normalizeVerbatim(own.text) === normalizeVerbatim(c.text))
        && hits.get(c.id)!.some(line => line >= low && line <= high);
    }));
    const detachedColumn = others.length > 0 && unique && low < hits.get(anchor.id)![0] - 5;
    if (unique && !peerInside && !detachedColumn) mark(group, 'grouping_extended', false);
    else mark(group, 'grouping_window', true);
  }
}
