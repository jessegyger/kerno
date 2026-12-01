/**
 * Combine's Enter, Tab, and Escape.
 * Attached here so combineTool.tsx stays unchanged.
 */
import { setToolActions } from '../sketch/registry';
import { useCombineStore } from './combineSession';

setToolActions('combine', {
  enterOrder: 160,
  tabOrder: 10,
  dismissOrder: 100,
  enter: () => {
    const store = useCombineStore.getState();
    if (!store.active) return false;
    store.commit();
    return true;
  },
  tab: () => {
    const store = useCombineStore.getState();
    if (!store.active) return false;
    store.setPick(store.pick === 'target' ? 'tool' : 'target');
    return true;
  },
  dismiss: () => {
    const store = useCombineStore.getState();
    if (!store.active) return false;
    store.close();
    return true;
  },
});
