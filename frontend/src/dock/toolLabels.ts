import type { ToolDescriptor } from '../types/protocol';

// Presentation only. Availability, permissions and parameters come from the registry.
const names: Record<string,string> = {
  "ai.explain_class": "解释当前类",
  "ai.explain_traffic_flow": "解释请求记录",
  "ai.generate_native_probe": "生成原生探针",
  "ai.generate_trace_probe": "生成追踪探针",
  "ai.summarize_workspace": "概括当前工作区",
  "apk.get_manifest": "查看应用清单",
  "apk.get_summary": "查看安装包摘要",
  "apk.list_files": "列出包内文件",
  "apk.read_file_text": "预览文本文件",
  "apk.resolve_resource": "查找资源编号",
  "dex.control_flow": "查看方法控制流",
  "dex.decompile_class": "阅读类的 Java 代码",
  "dex.disassemble_smali": "阅读 Smali 指令",
  "dex.find_xrefs": "查找符号引用",
  "dex.list_classes": "浏览 DEX 类",
  "dex.search_code": "搜索代码",
  "dex.search_strings": "搜索字符串",
  "dossier.get_full_profile": "基础档案和加壳迹象",
  "dynamic.attach": "连接应用进程",
  "dynamic.deploy_probe": "部署探针",
  "dynamic.detach": "断开应用会话",
  "dynamic.list_devices": "列出设备",
  "dynamic.list_probes": "列出探针",
  "dynamic.list_processes": "列出进程",
  "dynamic.run_script": "运行自定义脚本",
  "dynamic.trace_method": "追踪方法",
  "elf.decompile_function": "阅读原生函数",
  "elf.get_function_context": "查看原生函数上下文",
  "elf.inspect_library": "检查原生库",
  "elf.list_functions": "列出原生函数",
  "elf.list_libraries": "列出包内原生库",
  "emulator.app_action": "应用操作",
  "emulator.bind": "绑定自选设备",
  "emulator.check_env": "检查沙箱启动条件",
  "emulator.detect": "检测专属或自选环境",
  "emulator.diagnostic": "运行设备自检",
  "emulator.download": "核验平台工具或下载可选组件",
  "emulator.launch": "启动自选模拟器",
  "emulator.provision": "配置高级组件",
  "emulator.quick_launch": "快速启动",
  "emulator.sandbox_status": "查看沙箱与应用状态",
  "emulator.setup_sandbox": "一键配置沙箱",
  "emulator.snapshot": "管理快照",
  "emulator.stop": "停止模拟器",
  "emulator.verify": "核对发行包文件",
  "framework.manage_frida_server": "管理 Frida 服务",
  "framework.set_lsposed_scope": "管理 LSPosed 作用域",
  "framework.toggle_magisk_module": "管理 Magisk 模块",
  "frameworks.logs": "查看框架日志",
  "frameworks.modules": "列出框架模块",
  "frameworks.status": "查看框架状态",
  "inspector.describe_class": "查看类信息",
  "inspector.inspect_instances": "统计实例",
  "inspector.list_modules": "查看应用内存映射",
  "inspector.search_loaded_classes": "搜索已加载类",
  "rules.list_findings": "查看已有规则结果",
  "rules.list_rules": "查看规则清单",
  "rules.run_audit": "运行本地规则检查",
  "static.annotate": "保存标注或书签",
  "static.annotations": "查看已有标注",
  "static.call_hierarchy": "查看调用层次",
  "static.resources": "浏览包内资源",
  "static.search": "全局搜索",
  "static.usages": "查找使用位置",
  "synergy.attach_with_traffic": "连接进程并联动流量",
  "synergy.correlate_flow": "查看记录关联",
  "synergy.stop": "停止联动会话",
  "sysmon.dump_activity_stack": "查看应用页面栈",
  "sysmon.list_sandbox_files": "列出调试应用文件",
  "sysmon.query_export": "查询本地导出的数据库",
  "sysmon.query_sqlite": "查询调试应用数据表",
  "sysmon.read_shared_prefs": "读取偏好设置",
  "sysmon.stream_logcat": "读取应用日志",
  "traffic.diagnose": "诊断网络环境",
  "traffic.export_ca": "导出证书",
  "traffic.export_curl": "复制请求命令",
  "traffic.export_har": "导出请求记录",
  "traffic.get_flow": "查看单条请求",
  "traffic.install_ca_device": "安装设备证书",
  "traffic.list_flows": "列出请求记录",
  "traffic.replay_flow": "重放请求",
  "traffic.start_proxy": "启动代理",
  "traffic.status": "查看记录状态",
  "traffic.stop_proxy": "停止代理"
};
export function toolTitle(t:ToolDescriptor) {
  return t.name && t.name !== t.id ? t.name : names[t.id] || t.id;
}
const fieldsZh:Record<string,string>={active:'记录中',tunnelMitm:'隧道检查',owned:'当前实例归属已确认',booted:'启动完成',verified:'文件校验通过',canLaunch:'满足启动条件',items:'结果',rows:'行',columns:'列',files:'文件',hasMore:'还有下一页',functions:'函数',classes:'类',checks:'检查项',dexInventory:'DEX 文件',optionalComponents:'可选组件',components:'组件',readySnapshot:'发现快照文件'};
export function resultSummary(value:unknown) {
  if (Array.isArray(value)) return value.length ? '返回 '+value.length+' 条记录' : '未找到记录';
  if (value===null || value===undefined) return '本次没有返回数据';
  if (typeof value!=='object') return '返回值 · '+String(value).slice(0,120);
  const obj=value as Record<string,unknown>;
  for (const v of [obj.explanation,obj.message,obj.summary]) {
    if (typeof v==='string' && v.trim())return v.slice(0,420);
  }
  if (obj.state==='empty')return '本次没有匹配记录。';
  if (obj.state==='denied')return '当前权限无法读取，数据量未知。';
  if (obj.state==='error')return '本次读取失败，不能判断是否有记录。';
  if (obj.state==='records' && typeof obj.count==='number')return '匹配记录 '+obj.count+' 条';
  if (obj.note && typeof obj.note==='string')return obj.note.slice(0,240);
  const fields=Object.entries(value);
  const counts=fields.filter(([,v])=>Array.isArray(v)).map(([k,v])=>(fieldsZh[k]||k)+' '+v.length+' 条');
  const states=fields.filter(([,v])=>typeof v==='boolean').map(([k,v])=>(fieldsZh[k]||k)+' '+(v?'是':'否'));
  return [...states,...counts].slice(0,5).join(' · ') || (fields.length?'返回 '+fields.length+' 个字段，可在下方核对内容':'没有返回字段');
}
