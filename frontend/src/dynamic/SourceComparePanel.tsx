import { useEffect, useState } from 'react';
import { Code2, Search } from 'lucide-react';
import { SyntaxCodeView } from '../components/SyntaxCodeView';
import { usePrefs } from '../settings';
import type { ClassDetail, ClassSummary } from '../types/protocol';

interface Props {
  classes: ClassSummary[];
  target?: string;
  changeTarget: (target: string) => void;
  linked: ClassDetail | null;
  linkedLine?: number;
}

export function SourceComparePanel({
  classes,
  target,
  changeTarget,
  linked,
  linkedLine,
}: Props) {
  const { client } = usePrefs();
  const [query, filter] = useState('');
  const [language, setLanguage] = useState<'java' | 'smali'>('java');
  const [detail, setDetail] = useState<ClassDetail | null>(null);
  const [error, setError] = useState('');
  const name = target || classes[0]?.className;
  const linkedMatch = linked && linked.className === name ? linked : null;

  useEffect(() => {
    let active = true;
    setError('');
    setDetail(null);
    if (name && !linkedMatch) {
      void client
        .getClassDetail(name)
        .then((d) => {
          if (active) setDetail(d);
        })
        .catch((e) => {
          if (active) setError(e instanceof Error ? e.message : String(e));
        });
    }
    return () => {
      active = false;
    };
  }, [client, name, linkedMatch]);

  const code = linkedMatch || (detail?.className === name ? detail : null);
  const options: string[] = name ? [name] : [];
  const search = query.trim().toLowerCase();
  for (const cls of classes) {
    if (cls.className !== name && cls.className.toLowerCase().includes(search))
      options.push(cls.className);
    if (options.length >= 80) break;
  }

  return (
    <section className="d-panel">
      <div className="d-bar">
        <Code2 size={14} style={{ color: 'var(--accent)', flexShrink: 0 }} />
        <label className="ui-search-wrap" style={{ width: 145, height: 26 }}>
          <Search size={12} />
          <input
            aria-label="筛选对照类"
            placeholder="筛选类名…"
            value={query}
            onChange={(e) => filter(e.target.value)}
          />
        </label>
        <select
          className="ui-select"
          aria-label="当前对照类"
          value={name || ''}
          onChange={(e) => changeTarget(e.target.value)}
          style={{ flex: 1, height: 26 }}
        >
          {options.map((value) => (
            <option key={value} value={value}>
              {value}
            </option>
          ))}
        </select>
        <div className="seg-tabs compact">
          <button
            type="button"
            aria-pressed={language === 'java'}
            onClick={() => setLanguage('java')}
          >
            Java
          </button>
          <button
            type="button"
            aria-pressed={language === 'smali'}
            onClick={() => setLanguage('smali')}
          >
            Smali
          </button>
        </div>
        {linked && linked.className !== name && (
          <button
            type="button"
            className="ui-btn sm primary"
            onClick={() => changeTarget(linked.className)}
          >
            跳转关联类
          </button>
        )}
      </div>

      {error && (
        <div className="ui-alert" role="alert">
          <span>{error}</span>
        </div>
      )}

      {code ? (
        <div style={{ flex: 1, minHeight: 0, padding: 6 }}>
          <SyntaxCodeView
            code={language === 'java' ? code.javaSource : code.smaliSource}
            language={language}
            title={code.className}
            highlightLine={
              linkedMatch && language === 'java' ? linkedLine : undefined
            }
          />
        </div>
      ) : (
        <div className="ui-empty">
          <div className="ui-empty-icon">
            <Code2 size={20} />
          </div>
          <strong>
            {name
              ? error
                ? '无法读取类源码'
                : '正在反编译类源码…'
              : '当前样本没有可读取的类'}
          </strong>
        </div>
      )}
    </section>
  );
}
