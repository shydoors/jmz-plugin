import * as zlib from 'zlib';

export interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  localHeaderOffset: number;
}

const EOCD_SIG = 0x06054b50;
const CENTRAL_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;

/** 读取 zip 的中央目录条目 */
export function readZipEntries(buf: Buffer): ZipEntry[] {
  let eocd = -1;
  const stop = Math.max(0, buf.length - 22 - 0xffff);
  for (let i = buf.length - 22; i >= stop; i--) {
    if (buf.readUInt32LE(i) === EOCD_SIG) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) {
    throw new Error('不是有效的 zip 文件');
  }

  const count = buf.readUInt16LE(eocd + 10);
  let offset = buf.readUInt32LE(eocd + 16);
  const entries: ZipEntry[] = [];

  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(offset) !== CENTRAL_SIG) {
      throw new Error('zip 中央目录损坏');
    }
    const nameLength = buf.readUInt16LE(offset + 28);
    entries.push({
      method: buf.readUInt16LE(offset + 10),
      compressedSize: buf.readUInt32LE(offset + 20),
      localHeaderOffset: buf.readUInt32LE(offset + 42),
      name: buf.toString('utf8', offset + 46, offset + 46 + nameLength),
    });
    offset += 46 + nameLength + buf.readUInt16LE(offset + 30) + buf.readUInt16LE(offset + 32);
  }

  return entries;
}

/** 读取条目的压缩数据（未解压） */
export function readZipEntryRaw(buf: Buffer, entry: ZipEntry): Buffer {
  const local = entry.localHeaderOffset;
  if (buf.readUInt32LE(local) !== LOCAL_SIG) {
    throw new Error(`zip 条目损坏: ${entry.name}`);
  }
  const start =
    local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
  return buf.subarray(start, start + entry.compressedSize);
}

/** 按中央目录信息解压单个条目 */
export function readZipEntryData(buf: Buffer, entry: ZipEntry): Buffer {
  const raw = readZipEntryRaw(buf, entry);

  if (entry.method === 0) {
    return raw;
  }
  if (entry.method === 8) {
    return zlib.inflateRawSync(raw);
  }
  throw new Error(`不支持的压缩方式: ${entry.method}`);
}

/** 从 webp 文件头读取宽高，供页面在图片加载前占位 */
export function webpDimensions(
  data: Buffer
): { width: number; height: number } | undefined {
  if (
    data.length < 30 ||
    data.toString('ascii', 0, 4) !== 'RIFF' ||
    data.toString('ascii', 8, 12) !== 'WEBP'
  ) {
    return undefined;
  }
  const chunk = data.toString('ascii', 12, 16);

  if (chunk === 'VP8 ') {
    // 有损：3 字节帧标签 + 起始码 9d 01 2a，随后是 16 位宽高
    if (!(data[23] === 0x9d && data[24] === 0x01 && data[25] === 0x2a)) {
      return undefined;
    }
    return {
      width: data.readUInt16LE(26) & 0x3fff,
      height: data.readUInt16LE(28) & 0x3fff,
    };
  }

  if (chunk === 'VP8L') {
    // 无损：签名 2f，之后 14 位宽 + 14 位高（均减 1 存储）
    if (data[20] !== 0x2f) {
      return undefined;
    }
    const bits = data.readUInt32LE(21);
    return {
      width: (bits & 0x3fff) + 1,
      height: ((bits >> 14) & 0x3fff) + 1,
    };
  }

  if (chunk === 'VP8X') {
    // 扩展：24 位画布宽高（减 1 存储）
    return {
      width: 1 + (data[24] | (data[25] << 8) | (data[26] << 16)),
      height: 1 + (data[27] | (data[28] << 8) | (data[29] << 16)),
    };
  }

  return undefined;
}
