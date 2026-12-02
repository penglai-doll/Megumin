import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import defaults from '../../shared/settings-defaults.json';
import type { MeguminClient } from './api/client';
import { lexicon, type LexiconKey } from './i18n/lexicon';
export type ScreenStreamMode = 'h264' | 'mjpeg' | 'png';
export type EmulatorGpuMode = 'auto' | 'host' | 'angle_indirect' | 'swiftshader_indirect';
export type Settings = Omit<
  typeof defaults,
  'plugins' | 'runtime' | 'layout'
> & {
  plugins: Omit<typeof defaults.plugins, 'directories' | 'disabled'> & {
    directories: string[];
    disabled: string[];
  };
  runtime: Omit<typeof defaults.runtime, 'devices' | 'screenMode'> & {
    devices: string[];
    screenMode?: ScreenStreamMode;
    emulatorCores?: number;
    emulatorMemoryMb?: number;
    emulatorGpu?: EmulatorGpuMode;
    screenMaxSize?: number;
    screenBitrateMbps?: number;
  };
  layout: Record<string, number[]>;
};
type Snapshot = { settings: Settings; hasApiKey: boolean };
type Preferences = {
  settings: Settings;
  saved: Settings;
  hasKey: boolean;
  ready: boolean;
  client: MeguminClient;
  load: () => Promise<void>;
  preview: (v: Settings) => void;
  save: (v: Settings, key?: string) => Promise<void>;
  t: (key: LexiconKey) => string;
};
const Context = createContext<Preferences | null>(null);
export function usePrefs() {
  const value = useContext(Context);
  if (!value) throw Error('Missing settings provider');
  return value;
}
export function SettingsProvider({
  client,
  children,
}: {
  client: MeguminClient;
  children: ReactNode;
}) {
  const [saved, setSaved] = useState<Settings>(defaults as Settings);
  const [settings, preview] = useState<Settings>(defaults as Settings);
  const [hasKey, setKey] = useState(false);
  const [ready, setReady] = useState(false);
  const queue = useRef(Promise.resolve());
  const load = useCallback(async () => {
    const res: Snapshot = client.isLive
      ? await client.requestJson('/api/settings')
      : {
          settings:
            JSON.parse(
              localStorage.getItem('megumin.preview.settings') || 'null'
            ) || defaults,
          hasApiKey: false,
        };
    res.settings = Object.fromEntries(Object.entries(defaults).map(([key,value]) =>
      [key, {...value, ...res.settings[key as keyof Settings]}])) as Settings;
    if (!res.settings.runtime.screenMode) {
      res.settings.runtime.screenMode = 'h264';
    }
    if (!res.settings.runtime.emulatorCores) res.settings.runtime.emulatorCores = 4;
    if (!res.settings.runtime.emulatorMemoryMb) res.settings.runtime.emulatorMemoryMb = 4096;
    if (!res.settings.runtime.emulatorGpu) res.settings.runtime.emulatorGpu = 'auto';
    if (res.settings.runtime.screenMaxSize === undefined) res.settings.runtime.screenMaxSize = 720;
    if (!res.settings.runtime.screenBitrateMbps) res.settings.runtime.screenBitrateMbps = 4;
    setSaved(res.settings);
    preview(res.settings);
    setKey(res.hasApiKey);
    setReady(true);
  }, [client]);
  const save = useCallback(
    (next: Settings, key?: string) => {
      const op = queue.current.then(async () => {
        let res: Snapshot = { settings: next, hasApiKey: false };
        if (client.isLive)
          res = await client.requestJson('/api/settings', {
            method: 'PUT',
            body: JSON.stringify({ settings: next, apiKey: key }),
          });
        else
          localStorage.setItem(
            'megumin.preview.settings',
            JSON.stringify(next)
          );
        setSaved(res.settings);
        preview(res.settings);
        setKey(res.hasApiKey);
      });
      queue.current = op.catch(() => {});
      return op;
    },
    [client]
  );
  const a = settings.appearance,
    e = settings.editor;
  useLayoutEffect(() => {
    const root = document.documentElement;
    Object.assign(root.dataset, {
      theme: a.theme,
      experience: a.experience,
      style: a.chuunibyou ? 'arcane' : 'plain',
      art: a.illustration,
      motion: a.motion,
    });
    root.style.setProperty(
      '--font-sans',
      (e.uiFont === 'Inter' ? 'Inter Variable' : e.uiFont) +
        ', "Microsoft YaHei", system-ui, sans-serif'
    );
    root.style.setProperty(
      '--font-mono',
      (e.codeFont === 'JetBrains Mono'
        ? 'JetBrains Mono Variable'
        : e.codeFont) + ', Consolas, monospace'
    );
    root.style.setProperty('--code-size', e.codeSize + 'px');
    root.style.setProperty('--code-line', String(e.lineHeight));
    root.style.setProperty(
      '--code-liga',
      e.ligatures ? '"liga" 1' : '"liga" 0'
    );
    root.style.setProperty('--ui-zoom', String(e.scale / 100));
  }, [a, e]);
  const t = useCallback(
    (k: LexiconKey) => lexicon[k][a.chuunibyou ? 1 : 0],
    [a.chuunibyou]
  );
  return (
    <Context.Provider
      value={{ settings, saved, ready, hasKey, save, preview, load, client, t }}
    >
      {children}
    </Context.Provider>
  );
}
