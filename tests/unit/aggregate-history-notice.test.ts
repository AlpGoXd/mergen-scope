import { expect, it } from 'vitest';
import { createTransactionHistory } from '../../src/domain/transaction-history';
import { initialWorkspaceEngine, workspaceEngineReducer } from '../../src/stores/aggregate-workspace-store';

it('keeps an over-budget action undoable along with its message', () => {
  const initial = initialWorkspaceEngine();
  const engine = {...initial,history:createTransactionHistory({maxBytes:100})};
  const changed = workspaceEngineReducer(engine,{type:'change',toastMessage:'Removed trace',toastKind:'delete',command:{slice:'ui',action:{type:'SET',payload:{key:'ip3Gain',value:'12345'}}}});
  expect(changed.toastMessage).toBe('Removed trace');
  expect(changed.historyNotice).toBeNull();
  expect(changed.history.past).toHaveLength(1);
  expect(changed.present.ui.ip3Gain).toBe('12345');
  expect(workspaceEngineReducer(changed,{type:'undo'}).present.ui.ip3Gain).toBe(initial.present.ui.ip3Gain);
});
