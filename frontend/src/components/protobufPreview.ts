export function protobufPreview(base64: string): string {
  const raw = Uint8Array.from(atob(base64), (x) => x.charCodeAt(0));
  let pos = 0;
  const result: string[] = [];
  function integer() {
    let n = 0n;
    for (let s = 0n; s < 70n; s += 7n) {
      if (pos >= raw.length) throw Error();
      const v = raw[pos++];
      n |= BigInt(v & 127) << s;
      if (v < 128) return n;
    }
    throw Error();
  }
  function bytes(n: number) {
    if (!Number.isSafeInteger(n) || n < 0 || pos + n > raw.length)
      throw Error();
    const b = raw.slice(pos, pos + n);
    pos += n;
    return b;
  }
  const hex = (b: Uint8Array) =>
    Array.from(b.slice(0, 32), (v) => v.toString(16).padStart(2, '0')).join(
      ' '
    );
  try {
    while (pos < raw.length && result.length < 128) {
      const tag = integer(),
        field = tag >> 3n,
        wire = Number(tag & 7n);
      if (field < 1n || field > 536870911n) throw Error();
      if (wire === 0) result.push(field + ' · varint  ' + integer());
      else if (wire === 1 || wire === 5)
        result.push(
          field +
            ' · fixed' +
            (wire === 1 ? '64' : '32') +
            '  ' +
            hex(bytes(wire === 1 ? 8 : 4))
        );
      else if (wire === 2) {
        const n = Number(integer());
        result.push(field + ' · bytes[' + n + ']  ' + hex(bytes(n)));
      } else throw Error();
    }
  } catch {
    return result
      .concat('当前位置无法解码，可能缺少数据或消息描述。')
      .join('\n');
  }
  if (pos < raw.length) result.push('已显示前 128 个字段');
  return result.join('\n') || '空消息';
}
