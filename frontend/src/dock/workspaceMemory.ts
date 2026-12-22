import { createContext, useContext, useLayoutEffect, useState } from 'react';

// Bound to open APK tabs only. Do not serialize drafts, request contents or searches.
export type Scratch = Map<string, unknown>;
export const WorkspaceMemory = createContext<Scratch | null>(null);
export const PanelInstance = createContext('workspace');

export function useDraft<T>(name: string, initial: T) {
  const memory = useContext(WorkspaceMemory);
  const key = useContext(PanelInstance) + '/' + name;
  // Parent views remount for each workspace. Dockview moves preserve this hook.
  const [value, setValue] = useState<T>(() =>
    memory?.has(key) ? memory.get(key) as T : initial
  );
  useLayoutEffect(() => {
    memory?.set(key, value);
  }, [key, value, memory]);
  return [value, setValue] as const;
}
