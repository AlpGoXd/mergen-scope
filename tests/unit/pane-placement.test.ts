import { describe, expect, it } from 'vitest';
import { paneReducer, defaultPaneState } from '../../src/stores/pane-store';
import { buildPanes, canAssignTraceToPane, createPane, normalizeTracePaneMap } from '../../src/domain/pane-math';
import { canPlaceMembership, canRenderInPane, normalizeMemberships, planPaneRemoval, planPaneTypeChange } from '../../src/domain/pane-placement';
import { planOpenFiles } from '../../src/domain/open-files-plan';
import { canLinkX } from '../../src/domain/x-link';
import { readFileSync } from 'node:fs';
import { parseMeasurementFile } from '../../src/domain/parsers/parse-file';
import { buildNetworkProjectionDisplayTrace } from '../../src/domain/dataset-builders';
import { adaptDisplayTracesToLegacyTraces } from '../../src/domain/display-trace-adapter';
import { makeComplexDisplayTrace } from '../../src/types/display';
import { makeTestTrace } from './helpers';
const panes = buildPanes(4).map((p,i)=>({...p,id:['alpha','zeta','gamma','omega'][i] ?? p.id}));
const hz = (name:string) => ({...makeTestTrace(), id:name, name, units:{x:'Hz',y:'dBm'}});
const seconds = (name:string) => ({...makeTestTrace(), id:name, name, domain:'time' as const, units:{x:'s',y:'V'}});
describe('pane membership planning', () => {
 it('preserves explicit empty and removes invalid/duplicate IDs without inventing placement',()=>{ expect(normalizeMemberships(panes,[{trace:hz('a'),paneIds:[]},{trace:hz('b'),paneIds:['zeta','zeta','missing']}])).toEqual({a:[],b:['zeta']}); });
 it('prefers a nearer compatible pane after the removed pane over a distant earlier pane',()=>{const result=planPaneRemoval(panes,[{trace:hz('a'),paneIds:['gamma']},{trace:seconds('t'),paneIds:['zeta']}],['gamma']);expect(result.ok && result.plan.memberships.a).toEqual(['omega']);});
 it('retains copies and chooses previous compatible pane before next',()=>{const entries=[{trace:hz('a'),paneIds:['zeta']},{trace:hz('b'),paneIds:['zeta','omega']},{trace:seconds('t'),paneIds:['gamma']}];const result=planPaneRemoval(panes,entries,['zeta']);expect(result.ok).toBe(true);if(result.ok){expect(result.plan.memberships).toEqual({a:['alpha'],b:['omega'],t:['gamma']});expect(result.plan.moved[0]?.to).toBe('alpha');}expect(entries[0]?.paneIds).toEqual(['zeta']);});
 it('plans multiple removals against remaining members without incompatible fallback',()=>{const result=planPaneRemoval(panes,[{trace:hz('a'),paneIds:['zeta']},{trace:seconds('b'),paneIds:['alpha']},{trace:seconds('c'),paneIds:['omega']}],['zeta','gamma']);expect(result.ok).toBe(true);if(result.ok){expect(result.plan.memberships.a).toEqual([]);expect(result.plan.unplaced).toEqual(['a']);}});
 it('refuses removing every pane or stale IDs',()=>{expect(planPaneRemoval(panes,[],panes.map(p=>p.id)).ok).toBe(false);expect(planPaneRemoval(panes,[],['missing']).ok).toBe(false)});
 it('checks all members and does not bridge unknown units',()=>{const unknown={...hz('u'),units:{x:null,y:null}};expect(canPlaceMembership({trace:hz('a'),paneIds:[]},'alpha',panes,[{trace:unknown,paneIds:['alpha']}]).allowed).toBe(false);expect(canPlaceMembership({trace:unknown,paneIds:[]},'alpha',panes,[]).allowed).toBe(true);expect(canPlaceMembership({trace:hz('a'),paneIds:[]},'alpha',panes,[{trace:hz('b'),paneIds:['alpha']},{trace:seconds('c'),paneIds:['alpha']}]).allowed).toBe(false)});
 it('enforces Smith reflection capability during placement and removal',()=>{ const smith={...panes[0]!,renderMode:'smith' as const}; const table={...panes[1]!,renderMode:'table' as const}; const makeDisplay=(family:'S'|'Y'|'Z',col:number)=>makeComplexDisplayTrace(family,'d','n',{sourceType:'network-parameter',parameterFamily:family,basis:'native',row:0,col,component:'complex'},[],{xUnit:'Hz',semantics:'network-parameter'}); for (const family of ['S','Y','Z'] as const) expect(canRenderInPane({trace:{...hz(family),networkSource:{referenceOhms:50}},paneIds:[],displayTrace:makeDisplay(family,0)},smith).allowed).toBe(family === 'S'); expect(canRenderInPane({trace:hz('s21'),paneIds:[],displayTrace:{...makeDisplay('S',1),id:'s21'}},smith).allowed).toBe(false); expect(canRenderInPane({trace:hz('scalar'),paneIds:[]},smith).allowed).toBe(false); expect(canRenderInPane({trace:hz('scalar'),paneIds:[]},table).allowed).toBe(true); const plan=planPaneRemoval([smith,panes[2]!],[{trace:hz('scalar'),paneIds:[panes[2]!.id]}],[panes[2]!.id]); expect(plan.ok && plan.plan.unplaced).toEqual(['scalar']); });
 it('refuses missing pane and different-scale units',()=>{const mhz={...hz('mhz'),units:{x:'MHz',y:'dBm'}};const ms={...seconds('ms'),units:{x:'ms',y:'V'}};expect(canPlaceMembership({trace:hz('a'),paneIds:[]},'missing',panes,[]).allowed).toBe(false);expect(canPlaceMembership({trace:mhz,paneIds:[]},'alpha',panes,[{trace:hz('b'),paneIds:['alpha']}]).allowed).toBe(false);expect(canPlaceMembership({trace:ms,paneIds:[]},'alpha',panes,[{trace:seconds('s'),paneIds:['alpha']}]).allowed).toBe(false)});
 it('places constrained scalar before flexible reflection in either input order',()=>{const smith={...panes[0]!,renderMode:'smith' as const};const chart=panes[1]!;const removed=panes[2]!;const display=makeComplexDisplayTrace('flex','d','n',{sourceType:'network-parameter',parameterFamily:'S',basis:'native',row:0,col:0,component:'complex'},[],{xUnit:'Hz',semantics:'network-parameter'});const entries=[{trace:hz('flex'),paneIds:[removed.id],displayTrace:display},{trace:seconds('scalar'),paneIds:[removed.id]}];for(const list of [entries,[...entries].reverse()]){const result=planPaneRemoval([smith,chart,removed],list,[removed.id]);expect(result.ok).toBe(true);if(result.ok){expect(result.plan.memberships.flex).toEqual([smith.id]);expect(result.plan.memberships.scalar).toEqual([chart.id]);}}});
 it('rejects Z and Y even with file impedance and permits S22',()=>{const smith={...panes[0]!,renderMode:'smith' as const};const projection=(family:'S'|'Y'|'Z',row:number)=>makeComplexDisplayTrace('x','d','n',{sourceType:'network-parameter',parameterFamily:family,basis:'native',row,col:row,component:'complex'},[],{xUnit:'Hz'});const raw={...hz('x'),networkSource:{referenceOhms:50}};expect(canRenderInPane({trace:raw,paneIds:[],displayTrace:projection('S',1)},smith).allowed).toBe(true);for(const f of ['Y','Z'] as const){expect(canRenderInPane({trace:raw,paneIds:[],displayTrace:projection(f,1)},smith).allowed).toBe(false);expect(canRenderInPane({trace:raw,paneIds:[],displayTrace:projection(f,0)},smith).allowed).toBe(false);expect(canRenderInPane({trace:hz('x'),paneIds:[],displayTrace:projection(f,0)},smith).allowed).toBe(false);expect(canRenderInPane({trace:{...raw,networkSource:{referenceOhms:0}},paneIds:[],displayTrace:projection(f,0)},smith).allowed).toBe(false)}});
 it('handles 1000 same-unit traces without recursive stack growth',()=>{const input=Array.from({length:1000},(_,i)=>({trace:hz(`t${i}`),paneIds:['zeta']}));const result=planPaneRemoval(panes,input,['zeta']);expect(result.ok).toBe(true);if(result.ok)expect(result.plan.moved).toHaveLength(1000)},10000);
 it('accepts real file S11 dB using its own complex source and rejects S21',()=>{const parsed=parseMeasurementFile(readFileSync('test files/cascaded chain.s2p','utf8'),'cascaded chain.s2p');const dataset=parsed.datasets?.find(d=>d.family==='network');expect(dataset?.family).toBe('network');if(!dataset || dataset.family!=='network')throw Error('missing network');const displays=[buildNetworkProjectionDisplayTrace(dataset,{row:0,col:0,component:'magnitude-db',label:'S11'}),buildNetworkProjectionDisplayTrace(dataset,{row:1,col:0,component:'magnitude-db',label:'S21'})];const file={id:'fixture',fileName:'cascaded chain.s2p',meta:parsed.meta,traces:parsed.traces,datasets:[dataset],displayTraces:displays,touchstoneNetwork:parsed.touchstoneNetwork};const traces=adaptDisplayTracesToLegacyTraces([dataset],displays,file);expect(traces).toHaveLength(2);const smith={...panes[0]!,renderMode:'smith' as const};expect(canRenderInPane({trace:traces[0]!,paneIds:[],displayTrace:displays[0]},smith).allowed).toBe(true);expect(canRenderInPane({trace:traces[1]!,paneIds:[],displayTrace:displays[1]},smith).allowed).toBe(false);expect(canRenderInPane({trace:traces[0]!,paneIds:[],displayTrace:displays[1]},smith).allowed).toBe(false)});
 it('bounds difficult many-distinct-group planning without mutating inputs',()=>{const input=Array.from({length:40},(_,i)=>({trace:{...hz(`g${i}`),units:{x:`unit-${i}`,y:null}},paneIds:['zeta']}));const before=JSON.stringify(input);const result=planPaneRemoval(panes,input,['zeta']);expect(JSON.stringify(input)).toBe(before);if(!result.ok)expect(result.reason).toContain('work limit');else expect(result.plan.unplaced.length).toBeGreaterThan(0);},10000);
 it('plans a type switch through the shared relocation planner and refuses unconfirmed unplacement',()=>{
  const trace=hz('scalar'); const one=[{...panes[0]!,renderMode:'cartesian' as const}]; const entries=[{trace,paneIds:[one[0]!.id]}];
  const plan=planPaneTypeChange(one,entries,one[0]!.id,'smith'); expect(plan.ok && plan.plan.unplaced).toEqual(['scalar']); expect(plan.ok && plan.plan.requiresConfirmation).toBe(true);
  const initial={...defaultPaneState,panes:one,issuedPaneIds:[one[0]!.id],activePaneId:one[0]!.id,tracePaneMap:{scalar:[one[0]!.id]},paneActiveTraceMap:{[one[0]!.id]:'scalar'}};
  const refused=paneReducer(initial,{type:'SET_RENDER_MODE',payload:{paneId:one[0]!.id,mode:'smith',traces:entries}}); expect(refused).toBe(initial);
  const confirmed=paneReducer(initial,{type:'SET_RENDER_MODE',payload:{paneId:one[0]!.id,mode:'smith',traces:entries,confirmed:true}}); expect(confirmed.tracePaneMap.scalar).toEqual([]);
  const moved=planPaneTypeChange([one[0]!,panes[1]!],entries,one[0]!.id,'smith'); expect(moved.ok && moved.plan.memberships.scalar).toEqual([panes[1]!.id]); expect(moved.ok && moved.plan.requiresConfirmation).toBe(false);
 });
 it('refuses traces on Results panes, skips them during relocation/open, and resets resultsSource in createPane', () => {
  const resultsPane = { ...panes[0]!, renderMode: 'results' as const, typed: true, resultsSource: 'analysis-1' };
  const chartPane = { ...panes[1]!, renderMode: 'cartesian' as const, typed: false };
  const trace = hz('spectrum');
  expect(canRenderInPane({ trace, paneIds: [] }, resultsPane)).toEqual({
    allowed: false,
    reason: 'Results panes show an analysis card, not traces.',
  });
  expect(canPlaceMembership({ trace, paneIds: [] }, resultsPane.id, [resultsPane, chartPane], [])).toEqual({
    allowed: false,
    reason: 'Results panes show an analysis card, not traces.',
  });
  expect(canAssignTraceToPane(trace, resultsPane.id, [], {}, [resultsPane, chartPane])).toEqual({
    allowed: false,
    reason: 'Results panes show an analysis card, not traces.',
  });
  expect(normalizeTracePaneMap([trace], { [trace.name]: resultsPane.id }, [resultsPane, chartPane])).toEqual({
    [trace.name]: chartPane.id,
  });
  // Relocating from a removed pane skips the Results pane and leaves the trace unplaced if no other pane exists.
  const removal = planPaneRemoval([resultsPane, chartPane], [{ trace, paneIds: [chartPane.id] }], [chartPane.id]);
  expect(removal.ok && removal.plan.unplaced).toEqual([trace.name]);
  // createPane resets resultsSource and renderMode.
  const created = createPane(resultsPane, new Set([resultsPane.id]));
  expect(created.renderMode).toBe('cartesian');
  expect(created.typed).toBe(false);
  expect(created.xLinkGroup).toBeNull();
  expect(created.resultsSource).toBeNull();
  // Automatic open-files placement skips a Results pane and appends a new pane instead of retyping it.
  const openPlan = planOpenFiles(
    [{
      inputId: 'in-1',
      kind: 'data',
      name: 's.dat',
      result: { ok: true, fileId: 'f-1', selection: { kind: 'single', trace: { id: trace.id, key: 'k1' } } },
    }],
    {
      revision: 1,
      maxGrid: 4,
      issuedPaneIds: [resultsPane.id],
      duplicateChoices: {},
      state: {
        hasWork: false,
        files: [],
        panes: [resultsPane],
        grid: { cols: 1, rows: 1, colWeights: [1], rowWeights: [1], merges: [] },
        members: [],
        targetPaneId: resultsPane.id,
      },
      canPlace: (_t, pane) => pane.renderMode === 'results'
        ? { allowed: false, reason: 'Results panes show an analysis card, not traces.' }
        : { allowed: true },
      newPane: (_t, _p, issued) => createPane(resultsPane, new Set(issued)),
    },
  );
  expect(openPlan.ok).toBe(true);
  if (openPlan.ok) {
    expect(openPlan.steps.some(step => step.kind === 'new-pane')).toBe(true);
    const fileStep = openPlan.steps.find(step => step.kind === 'file');
    expect(fileStep?.kind === 'file' && fileStep.traces[0]?.paneIds[0]).not.toBe(resultsPane.id);
  }
  // Link X refuses Results panes.
  expect(canLinkX([resultsPane, chartPane], { [resultsPane.id]: null, [chartPane.id]: 'Hz' }, chartPane.id, resultsPane.id)).toEqual({
    ok: false,
    reason: 'Results panes have no X axis',
  });
  expect(canLinkX([resultsPane, chartPane], { [resultsPane.id]: null, [chartPane.id]: 'Hz' }, resultsPane.id, chartPane.id)).toEqual({
    ok: false,
    reason: 'Results panes have no X axis',
  });
 });
});
