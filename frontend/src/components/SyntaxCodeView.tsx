import {usePrefs} from '../settings';
import React, { useEffect, useRef, useMemo, useState } from 'react';
import { AlertTriangle, Check, Copy, Sparkles } from 'lucide-react';
import type { SecurityFinding,SymbolSpan } from '../types/protocol';
import { SEVERITY_STYLES } from './Icons';

interface SyntaxCodeViewProps {
  code: string;
  spans?:SymbolSpan[];
  onSymbol?:(s:SymbolSpan)=>void;
  onLineMenu?:(line:number,s:SymbolSpan|undefined,e:React.MouseEvent)=>void;
  onLine?:(line:number,s?:SymbolSpan)=>void;
  pcLines?:Record<number,number>;
  language: 'java' | 'smali' | 'xml' | 'json' | 'js' | 'c';
  highlightLine?: number | null;
  title?: string;
  action?: React.ReactNode;
  maxHeightClass?: string;
  inlineFindings?: SecurityFinding[];
  onAskAiAboutFinding?: (finding: SecurityFinding) => void;
}

interface Token {
  cls: string;
  text: string;
}

const JAVA_KEYWORDS = new Set([
  'package', 'import', 'public', 'private', 'protected', 'class', 'final', 'static', 'void',
  'native', 'throws', 'throw', 'return', 'new', 'if', 'else', 'try', 'catch', 'while', 'for',
  'boolean', 'byte', 'int', 'long', 'short', 'float', 'double', 'char', 'this', 'super', 'null',
  'true', 'false', 'extends', 'implements', 'interface', 'synchronized',
]);

const JS_KEYWORDS = new Set([
  'const', 'let', 'var', 'function', 'return', 'if', 'else', 'true', 'false', 'null', 'new',
  'async', 'await', 'for', 'of', 'in', 'try', 'catch', 'throw', 'typeof', 'undefined',
]);

const C_KEYWORDS = new Set([
  'auto', 'break', 'case', 'char', 'const', 'continue', 'default', 'do', 'double', 'else',
  'enum', 'extern', 'float', 'for', 'goto', 'if', 'inline', 'int', 'long', 'register', 'return',
  'short', 'signed', 'sizeof', 'static', 'struct', 'switch', 'typedef', 'union', 'unsigned',
  'void', 'volatile', 'while', 'bool', 'true', 'false', 'NULL', 'nullptr', 'size_t',
  'int8_t', 'int16_t', 'int32_t', 'int64_t', 'uint8_t', 'uint16_t', 'uint32_t', 'uint64_t',
  'uintptr_t', 'intptr_t', 'undefined', 'undefined4', 'undefined8', 'ulong', 'uint',
]);

function tokenizeLine(line: string, lang: SyntaxCodeViewProps['language']): Token[] {
  if (!line) return [{ cls: '', text: ' ' }];

  if (lang === 'xml') {
    const tokens: Token[] = [];
    const regex = /(<!--.*?-->|<\/?[\w:.-]+|\/>|>|[\w:.-]+(?==)|"[^"]*")/g;
    let last = 0;
    let m: RegExpExecArray | null;
    while ((m = regex.exec(line)) !== null) {
      if (m.index > last) tokens.push({ cls: '', text: line.slice(last, m.index) });
      const val = m[0];
      if (val.startsWith('<!--')) tokens.push({ cls: 'tok-cmt', text: val });
      else if (val.startsWith('<') || val === '>' || val === '/>') tokens.push({ cls: 'tok-tag', text: val });
      else if (val.startsWith('"')) tokens.push({ cls: 'tok-str', text: val });
      else tokens.push({ cls: 'tok-attr', text: val });
      last = regex.lastIndex;
    }
    if (last < line.length) tokens.push({ cls: '', text: line.slice(last) });
    return tokens;
  }

  if (lang === 'smali') {
    const trimmed = line.trimStart();
    if (trimmed.startsWith('#')) return [{ cls: 'tok-cmt', text: line }];
    const tokens: Token[] = [];
    const regex = /(#.*$|"(?:\\.|[^"\\])*"|\.[a-z-]+|:[a-zA-Z0-9_]+|\b[vp]\d+\b|L[a-zA-Z0-9_/$]+;|->[a-zA-Z0-9_<>]+|\b0x[0-9a-fA-F]+\b)/g;
    let last = 0;
    let m: RegExpExecArray | null;
    while ((m = regex.exec(line)) !== null) {
      if (m.index > last) tokens.push({ cls: 'tok-op', text: line.slice(last, m.index) });
      const val = m[0];
      if (val.startsWith('#')) tokens.push({ cls: 'tok-cmt', text: val });
      else if (val.startsWith('"')) tokens.push({ cls: 'tok-str', text: val });
      else if (val.startsWith('.')) tokens.push({ cls: 'tok-kw', text: val });
      else if (val.startsWith(':')) tokens.push({ cls: 'tok-ann', text: val });
      else if (/^[vp]\d+$/.test(val)) tokens.push({ cls: 'tok-reg', text: val });
      else if (val.startsWith('L')) tokens.push({ cls: 'tok-type', text: val });
      else if (val.startsWith('->')) tokens.push({ cls: 'tok-fn', text: val });
      else tokens.push({ cls: 'tok-num', text: val });
      last = regex.lastIndex;
    }
    if (last < line.length) tokens.push({ cls: 'tok-op', text: line.slice(last) });
    return tokens;
  }

  if (lang === 'json') {
    const tokens: Token[] = [];
    const regex = /("(?:\\.|[^"\\])*"\s*:|"(?:\\.|[^"\\])*"|\b(?:true|false|null)\b|-?\b\d+(?:\.\d+)?\b)/g;
    let last = 0;
    let m: RegExpExecArray | null;
    while ((m = regex.exec(line)) !== null) {
      if (m.index > last) tokens.push({ cls: '', text: line.slice(last, m.index) });
      const val = m[0];
      if (val.endsWith(':')) tokens.push({ cls: 'tok-attr', text: val });
      else if (val.startsWith('"')) tokens.push({ cls: 'tok-str', text: val });
      else if (/^(true|false|null)$/.test(val)) tokens.push({ cls: 'tok-kw', text: val });
      else tokens.push({ cls: 'tok-num', text: val });
      last = regex.lastIndex;
    }
    if (last < line.length) tokens.push({ cls: '', text: line.slice(last) });
    return tokens;
  }

  const kwSet = lang === 'java' ? JAVA_KEYWORDS : lang === 'c' ? C_KEYWORDS : JS_KEYWORDS;
  const tokens: Token[] = [];
  const regex = /(\/\/.*$|\/\*.*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|@[A-Za-z_]\w*|\b0x[0-9a-fA-F]+\b|\b\d+\b|\b[A-Za-z_]\w*(?=\s*\()|\b[A-Z][A-Za-z0-9_]*\b|\b[a-z_][A-Za-z0-9_]*\b)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(line)) !== null) {
    if (m.index > last) tokens.push({ cls: '', text: line.slice(last, m.index) });
    const val = m[0];
    if (val.startsWith('//') || val.startsWith('/*')) tokens.push({ cls: 'tok-cmt', text: val });
    else if (val.startsWith('"') || val.startsWith("'")) tokens.push({ cls: 'tok-str', text: val });
    else if (val.startsWith('@')) tokens.push({ cls: 'tok-ann', text: val });
    else if (/^(0x|\d)/.test(val)) tokens.push({ cls: 'tok-num', text: val });
    else if (kwSet.has(val)) tokens.push({ cls: 'tok-kw', text: val });
    else if (/^[A-Z]/.test(val)) tokens.push({ cls: 'tok-type', text: val });
    else if (line[regex.lastIndex] === '(') tokens.push({ cls: 'tok-fn', text: val });
    else tokens.push({ cls: '', text: val });
    last = regex.lastIndex;
  }
  if (last < line.length) tokens.push({ cls: '', text: line.slice(last) });
  return tokens;
}

export const SyntaxCodeView: React.FC<SyntaxCodeViewProps> = ({
  code,
  language,
  highlightLine,
  title, action,
  maxHeightClass = 'h-full',
  spans,onSymbol,onLineMenu,onLine,pcLines,
  inlineFindings = [],
  onAskAiAboutFinding,
}) => {
  const {t,settings}=usePrefs();
  const scroll=useRef<HTMLDivElement>(null);
  useEffect(()=>{if(highlightLine)scroll.current?.querySelector('[data-line="'+highlightLine+'"]')?.scrollIntoView({block:'nearest'})},[highlightLine,code]);
  const links=useMemo(()=>{const by=new Map<number,SymbolSpan[]>();for(const s of spans||[]){const a=by.get(s.line)||[];a.push(s);by.set(s.line,a)}return by},[spans]);
  const [copied, setCopied] = useState(false);

  const lines = useMemo(() => code.split('\n'), [code]);

  const findingsByLine = useMemo(() => {
    const map = new Map<number, SecurityFinding[]>();
    for (const f of inlineFindings) {
      if (f.location.line) {
        const list = map.get(f.location.line) || [];
        list.push(f);
        map.set(f.location.line, list);
      }
    }
    return map;
  }, [inlineFindings]);

  const handleCopy = () => {
    navigator.clipboard.writeText(code);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div
      className={`flex flex-col bg-[color:var(--surface-low,#08070d)] border border-white/[0.07] rounded-xl overflow-hidden shadow-[inset_0_1px_0_rgba(255,255,255,0.04)] ${maxHeightClass}`}
    >
      {title && (
        <div className="flex items-center justify-between px-3.5 py-2 bg-[color:var(--surface-high,#110e1c)]/95 border-b border-white/[0.07] shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <span className="w-2 h-2 rounded-full bg-[#d9a441]/80 shrink-0" />
            <span className="text-[11px] font-mono-code text-[#b4abc9] tracking-wide truncate">
              {title}
            </span>
          </div>
          {action}
          <button
            onClick={handleCopy}
            className="flex items-center gap-1 text-[11px] text-[#9b91b0] hover:text-[#f6d27a] px-2 py-0.5 rounded hover:bg-white/[0.05] transition-colors cursor-pointer shrink-0"
          >
            {copied ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
            <span>{copied ? 'Copied' : 'Copy'}</span>
          </button>
        </div>
      )}
      <div ref={scroll} className="source-text flex-1 overflow-auto font-mono-code text-[12.5px] leading-[1.68] py-2">
        {lines.map((line, idx) => {
          const lineNum = idx + 1;
          const lineFindings = findingsByLine.get(lineNum) || [];
          const isHighlighted = highlightLine === lineNum || lineFindings.length > 0;
          const tokens = tokenizeLine(line, language);
          return (
            <React.Fragment key={lineNum}>
              <div
                data-line={lineNum} onClick={()=>onLine?.(lineNum)} onContextMenu={onLineMenu?e=>{e.preventDefault();onLineMenu(lineNum,undefined,e)}:undefined}
                className={`flex px-3 transition-colors ${
                  isHighlighted
                    ? 'bg-[#e63946]/15 border-l-2 border-[#ff3b5c]'
                    : 'hover:bg-white/[0.025] border-l-2 border-transparent'
                }`}
              >
                <span className="w-11 shrink-0 select-none text-right pr-3.5 text-[11px] text-[var(--dim)] opacity-60 tabular-nums flex items-center justify-end gap-1.5">
                  {lineFindings.length > 0 && (
                    <span className="w-1.5 h-1.5 rounded-full bg-[#ff3b5c] shadow-[0_0_8px_#ff3b5c]" />
                  )}
                  <span>{settings.editor.lineNumbers==='pc'?(pcLines?.[lineNum]!==undefined?'0x'+pcLines[lineNum].toString(16):'·'):lineNum}</span>
                </span>
                <pre className="m-0 whitespace-pre text-[var(--ink)]">
                  {links.has(lineNum)?(()=>{
                    let pos=0;const chunks:React.ReactNode[]=[];
                    for(const s of links.get(lineNum)!){chunks.push(line.slice(pos,s.colStart));chunks.push(<button key={s.colStart} className="source-link" title={s.target} onClick={e=>{e.stopPropagation();onLine?.(lineNum,s);if(e.ctrlKey||e.metaKey)onSymbol?.(s)}} onContextMenu={e=>{if(onLineMenu){e.preventDefault();e.stopPropagation();onLineMenu(lineNum,s,e)}}}>{line.slice(s.colStart,s.colEnd)}</button>);pos=s.colEnd}return [...chunks,line.slice(pos)];
                  })():tokens.map((t,i)=><span key={i} className={t.cls}>{t.text}</span>)}
                </pre>
              </div>

              {/* Binary Ninja / Error-Lens style inline audit callout */}
              {lineFindings.map((finding) => {
                const sev = SEVERITY_STYLES[finding.severity];
                return (
                  <div
                    key={finding.id}
                    className="mx-4 my-1.5 ml-14 rounded-lg bg-gradient-to-r from-[#23101a]/95 to-[#151020]/95 border border-[#e63946]/40 px-3 py-2 flex flex-wrap items-center justify-between gap-2 shadow-lg"
                  >
                    <div className="flex items-start gap-2 min-w-0 flex-1">
                      <AlertTriangle className="w-3.5 h-3.5 text-[#ff5263] shrink-0 mt-0.5" />
                      <div className="min-w-0 font-sans">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className={`text-[9.5px] font-mono-code font-bold px-1.5 py-0.5 rounded ${sev.badge}`}>
                            {sev.label}
                          </span>
                          <span className="text-[11px] font-mono-code text-[#f6d27a]">{finding.ruleId}</span>
                          <span className="text-xs font-semibold text-white">{finding.title}</span>
                        </div>
                        <p className="text-[11px] text-[#c3b9d6] mt-0.5 leading-snug">
                          {finding.remediation}
                        </p>
                      </div>
                    </div>
                    {onAskAiAboutFinding && (
                      <button
                        onClick={() => onAskAiAboutFinding(finding)}
                        className="font-sans px-2.5 py-1 rounded-md text-[11px] bg-[#9d6bff]/20 hover:bg-[#9d6bff]/30 border border-[#9d6bff]/40 text-[#dccaff] flex items-center gap-1 shrink-0 cursor-pointer"
                      >
                        <Sparkles className="w-3 h-3 text-[#f6d27a]" />
                        <span>{t('ask')}</span>
                      </button>
                    )}
                  </div>
                );
              })}
            </React.Fragment>
          );
        })}
      </div>
    </div>
  );
};
