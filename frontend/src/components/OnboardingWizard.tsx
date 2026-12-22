import { useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  ArrowLeft,
  BookOpen,
  Braces,
  FolderOpen,
  Flame,
} from 'lucide-react';
import { usePrefs } from '../settings';
const themes = [
  ['obsidian', '曜石红魔'],
  ['slate', '极夜深蓝'],
  ['light', '羊皮纸浅色'],
  ['contrast', '高对比度'],
];
const steps = ['选择工作方式', '外观与存储', '连接分析助手', '开始使用'];
const endpoints: Record<string, string> = {
  deepseek: 'https://api.deepseek.com/v1',
  openai: 'https://api.openai.com/v1',
  ollama: 'http://127.0.0.1:11434/v1',
};
export function OnboardingWizard({ finished }: { finished: () => void }) {
  const { settings, saved, preview, save, client } = usePrefs();
  const [step, setStep] = useState(0);
  const [mode, setMode] = useState<string | null>(
    saved.appearance.experience
  );
  const [style, setStyle] = useState<boolean | null>(
    saved.appearance.chuunibyou
  );
  const [key, setKey] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    heading.current?.focus();
  }, [step]);
  const appearance = (next: Partial<typeof settings.appearance>) =>
    preview({ ...settings, appearance: { ...settings.appearance, ...next } });
  async function complete() {
    setBusy(true);
    try {
      await save(
        {
          ...settings,
          appearance: { ...settings.appearance, onboardingCompleted: true },
        },
        key || undefined
      );
      finished();
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  }
  return (
    <dialog
      ref={dialog}
      className="onboard"
      aria-labelledby="wizard-title"
      onCancel={(e) => e.preventDefault()}
    >
      <aside aria-hidden="true" className="wizard-art">
        <img src="./assets/megumin-hero-art.jpg" alt="" />
        <div>
          <Flame size={25} />
          <strong>MEGUMIN</strong>
          <p>
            {style === false
              ? '全栈 Android APK 静态反编译、ELF 伪 C 还原与动态真机审计工作台。'
              : '把目标 APK 交给我吧——清单一览无余、源码直抵核心，动态观测也一气呵成。'}
          </p>
        </div>
      </aside>
      <section className="wizard-form">
        <ol className="wizard-steps" aria-label="引导进度">
          {steps.map((s, i) => (
            <li
              key={s}
              aria-current={i === step ? 'step' : undefined}
              className={i <= step ? 'filled' : ''}
              title={s}
            />
          ))}
        </ol>
        <div className="wizard-body" key={step}>
          <small>{step + 1} / 4</small>
          <h1 id="wizard-title" ref={heading} tabIndex={-1}>
            {steps[step]}
          </h1>
          {step === 0 && (
            <>
              <fieldset>
                <legend>分析界面</legend>
                <div className="wizard-choices">
                  {[
                    ['simple', '简洁模式', '先看风险结论与证据'],
                    ['expert', '专业模式', '并排阅读源码、汇编与日志'],
                  ].map(([id, title, desc]) => (
                    <button
                      type="button"
                      key={id}
                      aria-pressed={mode === id}
                      onClick={() => {
                        setMode(id);
                        appearance({ experience: id });
                      }}
                    >
                      {id === 'simple' ? <BookOpen /> : <Braces />}
                      <strong>{title}</strong>
                      <span>{desc}</span>
                    </button>
                  ))}
                </div>
              </fieldset>
              <fieldset>
                <legend>界面文案</legend>
                <div className="choice-strip">
                  {['常规直白', '中二红魔'].map((s, i) => (
                    <button
                      key={s}
                      aria-pressed={style === Boolean(i)}
                      onClick={() => {
                        setStyle(Boolean(i));
                        appearance({ chuunibyou: Boolean(i) });
                      }}
                    >
                      {s}
                    </button>
                  ))}
                </div>
                <p>
                  {style ? '红魔星盘 · EXPLOSION!!' : '分析总览 · 一键全量分析'}
                </p>
              </fieldset>
            </>
          )}
          {step === 1 && (
            <>
              <fieldset>
                <legend>主题</legend>
                <div className="theme-choices">
                  {themes.map(([id, name]) => (
                    <button
                      data-swatch={id}
                      aria-pressed={settings.appearance.theme === id}
                      key={id}
                      onClick={() => appearance({ theme: id })}
                    >
                      <i />
                      {name}
                    </button>
                  ))}
                </div>
              </fieldset>
              <label>
                默认存储目录
                <div className="directory-field">
                  <input
                    value={settings.storage.baseDir}
                    placeholder="系统应用数据目录"
                    onChange={(e) =>
                      preview({
                        ...settings,
                        storage: {
                          ...settings.storage,
                          baseDir: e.target.value,
                        },
                      })
                    }
                  />
                  {client.isTauriDesktop && (
                    <button
                      className="command"
                      aria-label="选择目录"
                      onClick={async () => {
                        try {
                          const dir =
                            await window.__TAURI_INTERNALS__?.invoke?.<
                              string | null
                            >('pick_directory');
                          if (dir)
                            preview({
                              ...settings,
                              storage: { ...settings.storage, baseDir: dir },
                            });
                        } catch (e) {
                          setError(String(e));
                        }
                      }}
                    >
                      <FolderOpen size={17} />
                    </button>
                  )}
                </div>
              </label>
            </>
          )}
          {step === 2 && (
            <>
              <p>接入模型后可询问当前样本，也可以先使用本地分析。</p>
              <label>
                服务提供商
                <select
                  value={settings.ai.provider}
                  onChange={(e) => {
                    const provider = e.target.value;
                    setKey('');
                    preview({
                      ...settings,
                      ai: {
                        ...settings.ai,
                        provider,
                        baseUrl: endpoints[provider],
                        model: provider === 'deepseek' ? 'deepseek-chat' : '',
                      },
                    });
                  }}
                >
                  {Array.from(
                    new Set([...Object.keys(endpoints), settings.ai.provider])
                  ).map((p) => (
                    <option key={p}>{p}</option>
                  ))}
                </select>
              </label>
              <label>
                服务地址
                <input
                  value={settings.ai.baseUrl}
                  onChange={(e) =>
                    preview({
                      ...settings,
                      ai: { ...settings.ai, baseUrl: e.target.value },
                    })
                  }
                />
              </label>
              <label>
                模型名称
                <input
                  value={settings.ai.model}
                  onChange={(e) =>
                    preview({
                      ...settings,
                      ai: { ...settings.ai, model: e.target.value },
                    })
                  }
                />
              </label>
              <label>
                API 密钥
                <input
                  type="password"
                  autoComplete="new-password"
                  value={key}
                  onChange={(e) => setKey(e.target.value)}
                />
              </label>
            </>
          )}
          {step === 3 && (
            <>
              <div className="ready-sigil">
                <Flame size={42} />
              </div>
              <h2>{style ? '咏唱准备完毕。' : '工作台已就绪。'}</h2>
              <p>
                打开 APK
                后，你可以在总览查看分析结论，从基础档案核对样本身份，再进入源码查看证据。
              </p>
            </>
          )}
        </div>
        {error && <p role="alert">{error}</p>}
        <footer>
          {step === 0 && (
            <button className="command primary" disabled={busy} onClick={() => void complete()}>直接进入工作台</button>
          )}
          {step > 0 && (
            <button
              className="command"
              disabled={busy}
              onClick={() => setStep(step - 1)}
            >
              <ArrowLeft size={15} />
              上一步
            </button>
          )}
          {step === 2 && (
            <button
              className="command"
              onClick={() => {
                setKey('');
                preview({ ...settings, ai: saved.ai });
                setStep(3);
              }}
            >
              暂时跳过
            </button>
          )}
          <button
            className={step === 0 ? "command" : "command primary"}
            disabled={busy || (step === 0 && (mode === null || style === null))}
            onClick={() => (step === 3 ? void complete() : setStep(step + 1))}
          >
            {step === 0 ? '继续设置' : step === 3 ? '开始使用' : '下一步'}
            <ArrowRight size={15} />
          </button>
        </footer>
      </section>
    </dialog>
  );
}
