import { describe, it, expect } from 'vitest';
import {
  newRun, upsertRun, parseBehavior, addRuleStats, errorShape, summarize, ruleTable, alerts, oosStat, inRange, exportBehavior, MAX_RUNS, EMPTY_BEHAVIOR,
  type BehaviorRun,
} from '../../../utils/core/behavior';
import type { IssueGroup } from '../../../utils/core/review';

const g = (rule: string, severity: 'block' | 'confirm' | 'auto', rows: number[]): IssueGroup =>
  ({ rule, severity, rows, changes: true, findings: rows.map((r) => ({ rule, rowIndex: r, colIndex: 0 })) }) as unknown as IssueGroup;

const run = (id: string, patch: Partial<BehaviorRun> = {}): BehaviorRun => ({ ...newRun(id, new Date('2026-12-17T10:00:00Z'), 'web'), ...patch });

describe('behavior log', () => {
  it('store: parse, upsert by id, cap', () => {
    expect(parseBehavior(null).runs).toEqual([]);
    expect(parseBehavior('nope').enabled).toBe(true);
    let s = upsertRun(EMPTY_BEHAVIOR, run('a'));
    s = upsertRun(s, run('a', { rows: 5 }));
    expect(s.runs).toHaveLength(1);
    expect(s.runs[0].rows).toBe(5);
    for (let i = 0; i < MAX_RUNS + 3; i++) s = upsertRun(s, run(`x${i}`));
    expect(s.runs).toHaveLength(MAX_RUNS);
    expect(parseBehavior(JSON.stringify({ ...s, enabled: false })).enabled).toBe(false);
  });

  it('rule stats: blocks, auto, accepted / rejected / pending', () => {
    const r = run('a');
    addRuleStats(r, [
      g('name-empty', 'block', [1]),
      g('sku-missing', 'auto', [2, 3]),
      g('barcode-duplicate', 'confirm', [4, 5, 6]),
      g('loss-alert', 'confirm', [7]),
    ], { rules: {}, rows: { 'barcode-duplicate:4': 'accept', 'barcode-duplicate:5': 'reject' } });
    expect(r.blocks).toEqual({ 'name-empty': 1, 'barcode-duplicate': 1 });
    expect(r.rules['sku-missing']).toMatchObject({ rows: 2, auto: true });
    expect(r.rules['barcode-duplicate']).toMatchObject({ rows: 3, accepted: 1, rejected: 1, pending: 1 });
    expect(r.rules['loss-alert']).toMatchObject({ rows: 1, accepted: 0, rejected: 0, pending: 0 }); // left on its default: not a decision
  });

  it('errors keep the type and the function, never the message', () => {
    const e = new TypeError('cell "Pepsi 330ml" is bad');
    e.stack = 'TypeError: cell "Pepsi 330ml" is bad\n    at buildOutputs (x.js:1:2)\n    at y (y.js:1:1)';
    const shape = errorShape(e, 4);
    expect(shape).toEqual({ phase: 4, where: 'buildOutputs', type: 'TypeError' });
    expect(JSON.stringify(shape)).not.toContain('Pepsi');
    expect(errorShape('x', 3)).toEqual({ phase: 3, where: 'log', type: 'Error' });
  });

  it('summary, rule table, alerts', () => {
    const runs = Array.from({ length: 6 }, (_, i) => run(`r${i}`, {
      reached: i < 4 ? 5 : 3, mode: i === 0 ? 'upload' : 'dry', phases: { 3: 120 },
      rules: { 'id-repaired': { rows: 2, accepted: i === 0 ? 1 : 0, rejected: 1, pending: 0 } },
      blocks: i >= 4 ? { 'barcode-text': 1 } : {},
      errors: i === 5 ? [{ phase: 4, where: 'buildOutputs', type: 'TypeError' }] : [],
      upload: i === 0 ? { outcome: 'partial', dry: false, rejected: 3, known: 1, newMessages: 1 } : undefined,
      tax: i === 1 ? { registered: true, explicitOos: { rows: 3, chosen: 's' } } : undefined,
    }));
    const s = summarize(runs);
    expect(s.avgDecisions).toBe(1); // one rule decided per file
    expect(s).toMatchObject({ runs: 6, uploads: 1, dry: 5, reachedUpload: 4, stoppedIn3: 2, decided: 7, rejected: 6, errors: 1, errorPhase: 4, avgReview: 120 });
    expect(ruleTable(runs)[0]).toMatchObject({ rule: 'id-repaired', files: 6, rows: 12, accepted: 1, rejected: 6 });
    expect(alerts(runs).map((a) => a.kind)).toEqual(['overruled', 'error', 'blocker', 'rejected-after-checks']);
    expect(oosStat(runs)).toEqual({ files: 1, rows: 3, oos: 0, s: 1, pending: 0 });
    expect(oosStat([run('q', { tax: { registered: true, explicitOos: { rows: 2 } } })])).toMatchObject({ files: 1, pending: 1 });
  });

  it('range and export', () => {
    const now = new Date('2026-12-17T12:00:00Z');
    const old = run('old', { at: '2026-10-01T00:00:00Z' });
    expect(inRange([old, run('new')], 30, now).map((r) => r.id)).toEqual(['new']);
    expect(inRange([old], null, now)).toHaveLength(1);
    expect(JSON.parse(exportBehavior({ ...EMPTY_BEHAVIOR, runs: [old] }))).toMatchObject({ kind: 'rewaa-helper-behavior', runs: [{ id: 'old' }] });
  });
});
