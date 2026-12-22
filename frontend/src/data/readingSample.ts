import type { ClassDetail } from '../types/protocol';

export function catalogExample(base: ClassDetail): ClassDetail {
  return {
    ...base,
    javaSource: `package com.crimson.vault.net;

import okhttp3.Request;

public final class ApiClient {
    private static final String HOST = "https://library.example.test";

    // 合成记录示例。页码来自当前列表，返回值包含图书的 available 字段。
    public Request catalog(int page) {
        return new Request.Builder()
            .url(HOST + "/v1/catalog?page=" + page)
            .get()
            .build();
    }
}`,
    smaliSource: '// 示例只提供 Java 代码，未生成 DEX 指令。',
    methods: [{ name: 'catalog', signature: '(I)Lokhttp3/Request;', accessFlags: ['public'], lineStart: 9 }],
    fields: [{ name: 'HOST', fieldType: 'String', accessFlags: ['private','static','final'] }],
    xrefsIn: [], xrefsOut: [],
  };
}

// Isolated, deterministic records. No HTTP requests or device actions.
const paths = ['catalog', 'catalog', 'recommendations', 'updates', 'history', 'library', 'lookup', 'covers'];
const flows = Array.from({length: 64}, (_, i) => {
  const host = i % 8 === 7 ? 'images.example.test' : 'library.example.test';
  const path = '/v1/' + paths[i % paths.length] + '?page=' + (i+1);
  return { id: 'example-' + (i+1), method: i % 8 === 6 ? 'POST' : 'GET',
    status: i === 3 ? 204 : i === 4 ? 404 : 200, host, path, url: 'https://' + host + path,
    mime: 'application/json', protocol: 'HTTP/2', waitMs: 18 + i * 13 % 87 };
});

function body(text: string, truncated = false) {
  const data = new TextEncoder().encode(text);
  return {text, bytes: data.length, base64: btoa(String.fromCharCode(...data)), truncated};
}

export async function readSample(id: string, args: Record<string, unknown>) {
  switch (id) {
    case 'traffic.status': return { active: false };
    case 'traffic.list_flows': return flows;
    case 'synergy.correlate_flow': return flows.slice(0, 2).map(f => ({
      flowId: f.id, eventId: 'sample', className: 'com.crimson.vault.net.ApiClient', line: 11
    }));
    case 'traffic.get_flow': {
      const i = flows.findIndex(f => f.id === args.id);
      if (i < 0) throw Error('未找到示例记录');
      const flow = flows[i];
      const page = i+1;
      // Different read delays make rapid back-to-back selections reproducible.
      await new Promise(resolve => setTimeout(resolve, i === 0 ? 180 : 45));
      if (i === 5) throw Error('此示例模拟记录读取失败');
      const text = flow.status === 204 ? '' : JSON.stringify(flow.status === 404
        ? { message: '本地示例中没有历史记录' }
        : { page, total: 768, hasMore: page < 64, items: Array.from({length:12}, (_,n) => ({
          id: i*12+n+1,
          title: ['星图手册','夜航指南','云的图鉴','月面日记'][n%4] + ' · ' + page,
          available: (i+n)%3 !== 0,
          section: ['科学','旅行','自然','随笔'][n%4]
        })) });
      return {...flow,
        requestHeaders: [{name:'Accept',value:'application/json'}],
        responseHeaders: [{name:'Content-Type',value:flow.mime}, {name:'X-Page',value:String(page)}],
        requestBody: body(flow.method === 'POST' ? JSON.stringify({page}) : ''),
        responseBody: i===2 ? body(text.slice(0,172),true) : body(text) };
    }
    default: throw Error('示例数据只支持本地阅读，请连接分析引擎');
  }
}
