/**
 * Where phase 7's learning lives: this browser's localStorage (the extension's
 * own storage when it runs as the extension). Nothing is sent anywhere; the
 * user shares rules by exporting a file.
 */
import { useEffect, useState } from 'react';
import { parseStore, type LearningStore } from '../utils/core/learning';

export const LEARNING_KEY = 'rewaa-helper:learning';
const EVENT = 'rewaa-helper:learning';

export function loadLearning(): LearningStore {
  try { return parseStore(localStorage.getItem(LEARNING_KEY)); } catch { return parseStore(null); }
}

/** Reads, changes and saves the store; every open view is told. */
export function updateLearning(change: (s: LearningStore) => LearningStore): LearningStore {
  const next = change(loadLearning());
  try { localStorage.setItem(LEARNING_KEY, JSON.stringify(next)); } catch { /* quota / private mode */ }
  try { window.dispatchEvent(new Event(EVENT)); } catch { /* no window (tests) */ }
  return next;
}

/** The store, kept current when another view (or tab) changes it. */
export function useLearning(): LearningStore {
  const [store, setStore] = useState<LearningStore>(loadLearning);
  useEffect(() => {
    const reload = () => setStore(loadLearning());
    const onStorage = (e: StorageEvent) => { if (e.key === LEARNING_KEY) reload(); };
    window.addEventListener(EVENT, reload);
    window.addEventListener('storage', onStorage);
    return () => { window.removeEventListener(EVENT, reload); window.removeEventListener('storage', onStorage); };
  }, []);
  return store;
}
