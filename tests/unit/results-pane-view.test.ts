import { describe, expect, it } from 'vitest';
import type { AnalysisInstance } from '../../src/types/analysis-instance';
import {
  analysisCardTitle,
  buildResultsPaneView,
  formatResultsCsv,
  formatResultsTsv,
  placeholderRowsForTool,
} from '../../src/domain/analysis/results-pane-view';

const makeInstance = (toolId: string): AnalysisInstance => ({
  id: 'analysis-1',
  toolId,
  source: { traceId: 't1' },
  params: {},
  collapsed: false,
});

describe('results-pane-view shaping', () => {
  it('shapes headline + numeric rows for Measure tools', () => {
    const view = buildResultsPaneView(
      makeInstance('ip3'),
      {
        outputs: [{
          type: 'numbers',
          values: { oip3_avg: 25.4, oip3_l: 25.1, oip3_u: 25.7, deltaL: 42.3, deltaU: 43.1 },
        }],
      },
      { x: 'Hz', y: 'dBm' },
    );
    expect(view.state).toBe('results');
    expect(view.table).toBeNull();
    expect(view.rows.map(r => r.label)).toEqual(['OIP3', 'OIP3 lower', 'OIP3 upper', 'Delta lower', 'Delta upper']);
    expect(view.rows[0]?.value).toContain('dBm');
    expect(formatResultsTsv(view)).toContain('OIP3\t');
    expect(formatResultsCsv(view)).toContain('Metric,Value\nOIP3,');
  });

  it('shapes peak-table as a structured table with right-aligned values', () => {
    const view = buildResultsPaneView(
      makeInstance('peak-table'),
      {
        outputs: [{
          type: 'table',
          columns: [{ id: 'rank', title: '#' }, { id: 'freq', title: 'Freq' }, { id: 'amp', title: 'Amp' }],
          rows: [[1, 1e6, -10.5], [2, 2e6, -22.0]],
        }],
      },
      { x: 'Hz', y: 'dBm' },
    );
    expect(view.state).toBe('results');
    expect(view.rows).toEqual([]);
    expect(view.table?.columns.map(c => c.align)).toEqual(['left', 'right', 'right']);
    expect(view.table?.rows).toHaveLength(2);
    expect(formatResultsTsv(view)).toContain('#\tX (Hz)\tY (dBm)');
  });

  it('keeps placeholder dash rows when waiting on a fixed-row tool', () => {
    const view = buildResultsPaneView(
      makeInstance('ip3'),
      { reason: 'Place four markers (f1, f2, IM3 lower, IM3 upper).' },
      { x: 'Hz', y: 'dBm' },
    );
    expect(view.state).toBe('waiting');
    expect(view.message).toBe('Place four markers (f1, f2, IM3 lower, IM3 upper).');
    expect(view.rows.length).toBeGreaterThan(0);
    expect(view.rows.every(row => row.value === '—' && row.placeholder)).toBe(true);
  });

  it('returns no placeholder rows for variable-row tools and includes harmonics placeholders', () => {
    expect(placeholderRowsForTool('peak-table')).toEqual([]);
    expect(placeholderRowsForTool('crossings')).toEqual([]);
    expect(analysisCardTitle(makeInstance('peak-table'))).toBe('Peak Table');
    expect(placeholderRowsForTool('harmonics').map(r => r.label)).toEqual([
      'THD', 'Fundamental', 'THD+N', 'SNR', 'SINAD', 'ENOB', 'SFDR', 'Noise floor',
    ]);
  });

  it('exposes headline note visibly on the first row', () => {
    const view = buildResultsPaneView(
      makeInstance('bandwidth'),
      {
        outputs: [{
          type: 'numbers',
          values: { bandwidth: 2e6, centre: 10e6, left: 9e6, right: 11e6, refAmp: -3, refX: 10e6 },
        }],
      },
      { x: 'Hz', y: 'dBm' },
    );
    expect(view.state).toBe('results');
    expect(view.rows[0]?.label).toBe('Bandwidth');
    expect(view.rows[0]?.note).toContain('centre');
    expect(view.rows[0]?.note).toContain('→');
  });
});
