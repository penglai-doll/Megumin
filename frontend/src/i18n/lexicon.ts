export const lexicon = {
  subtitle:['APK 静态与动态分析工作台','红魔解析工坊'],
  dossier:['基础档案','魔导档案'],
  overview:['分析总览','红魔星盘'], static:['静态反编译','秘术法典'], dynamic:['动态分析','现界观测'],
  plugins:['插件中心','魔导工坊'], mcp:['AI 与 MCP','使魔契约'], settings:['系统设置','咏唱设定'],
  analyze:['一键全量分析','EXPLOSION!!'], analyzing:['正在分析…','爆裂魔法咏唱中…'],
  assistant:['AI 分析助手','豆之助'], command:['搜索类、方法、字符串或工具…','咏唱命令栏 · 检索符号与魔导工具…'],
  ready:['分析引擎就绪','100 MP · 待命'], done:['分析完成','0 MP · 爆裂咏唱完毕'],
  progress:['分析进度','MANA'], report:['安全审计报告','红魔安全审计报告'],
  pipeline:['分析阶段','咏唱次序'], ask:['询问 AI','问使魔'],
  signal:['探针事件','观测记录'], pluginTitle:['插件与工具','Grimoire · Harness 插件工坊'],
  mcpTitle:['AI 与 MCP 接入','Familiar Gate · AI 使魔与 MCP 开放接口中心'],
} as const;
export type LexiconKey = keyof typeof lexicon;
