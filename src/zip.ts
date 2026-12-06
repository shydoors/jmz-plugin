import * as fs from 'fs';
import * as zlib from 'zlib';

export interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  localHeaderOffset: number;
  /** 首次读取本地头后缓存的数据起始偏移，避免重复读头 */
  dataOffset?: number;
}

/** 可随机读取的字节源，避免整包载入内存 */
export interface ByteSource {
  readonly size: number;
  read(offset: number, length: number): Promise<Buffer>;
}

/** 本地文件：按偏移读取 */
export class FileSource implements ByteSource {
  private constructor(
    private readonly handle: fs.promises.FileHandle,
    readonly size: number
  ) {}

  static async open(path: string): Promise<FileSource> {
    const handle = await fs.promises.open(path, 'r');
    try {
      const stat = await handle.stat();
      return new FileSource(handle, stat.size);
    } catch (err) {
      await handle.close();
      throw err;
    }
  }

  async read(offset: number, length: number): Promise<Buffer> {
    const size = Math.max(0, Math.min(length, this.size - offset));
    if (size === 0) {
      return Buffer.alloc(0);
    }
    const buf = Buffer.allocUnsafe(size);
    let filled = 0;
    while (filled < size) {
      const { bytesRead } = await this.handle.read(buf, filled, size - filled, offset + filled);
      if (bytesRead === 0) {
        break;
      }
      filled += bytesRead;
    }
    return filled === size ? buf : buf.subarray(0, filled);
  }

  close(): Promise<void> {
    return this.handle.close();
  }
}

/** 已读入内存的整包数据，作为无法随机读文件时的兜底 */
export class BufferSource implements ByteSource {
  constructor(private readonly buf: Buffer) {}

  get size(): number {
    return this.buf.length;
  }

  read(offset: number, length: number): Promise<Buffer> {
    return Promise.resolve(this.buf.subarray(offset, offset + Math.max(0, length)));
  }
}

const EOCD_SIG = 0x06054b50;
const EOCD64_SIG = 0x06064b50;
const EOCD64_LOCATOR_SIG = 0x07064b50;
const CENTRAL_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;

/** 读取 zip 的中央目录条目，兼容 zip64 */
export async function readZipEntries(source: ByteSource): Promise<ZipEntry[]> {
  if (source.size < 22) {
    throw new Error('不是有效的 zip 文件');
  }
  const tailLength = Math.min(source.size, 22 + 0xffff);
  const tailStart = source.size - tailLength;
  const tail = await source.read(tailStart, tailLength);

  let eocd = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tail.readUInt32LE(i) === EOCD_SIG) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) {
    throw new Error('不是有效的 zip 文件');
  }

  let count = tail.readUInt16LE(eocd + 10);
  let cdSize = tail.readUInt32LE(eocd + 12);
  let cdOffset = tail.readUInt32LE(eocd + 16);

  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    const zip64 = await readZip64Directory(source, tailStart + eocd);
    if (zip64) {
      count = zip64.count;
      cdSize = zip64.size;
      cdOffset = zip64.offset;
    }
  }

  if (cdSize < 0 || cdOffset < 0 || cdOffset + cdSize > source.size) {
    throw new Error('zip 中央目录损坏');
  }
  const cd = await source.read(cdOffset, cdSize);

  const entries: ZipEntry[] = [];
  let offset = 0;
  for (let i = 0; i < count; i++) {
    if (offset + 46 > cd.length || cd.readUInt32LE(offset) !== CENTRAL_SIG) {
      throw new Error('zip 中央目录损坏');
    }
    const method = cd.readUInt16LE(offset + 10);
    const nameLength = cd.readUInt16LE(offset + 28);
    const extraLength = cd.readUInt16LE(offset + 30);
    const commentLength = cd.readUInt16LE(offset + 32);
    const nameStart = offset + 46;
    let compressedSize = cd.readUInt32LE(offset + 20);
    let localHeaderOffset = cd.readUInt32LE(offset + 42);

    // 32 位字段溢出时，实际值存放在 zip64 扩展字段中
    if (compressedSize === 0xffffffff || localHeaderOffset === 0xffffffff) {
      const extraStart = nameStart + nameLength;
      const extraEnd = extraStart + extraLength;
      let p = extraStart;
      while (p + 4 <= extraEnd) {
        const id = cd.readUInt16LE(p);
        const length = cd.readUInt16LE(p + 2);
        if (id === 0x0001) {
          let q = p + 4;
          const qEnd = Math.min(extraEnd, q + length);
          if (cd.readUInt32LE(offset + 24) === 0xffffffff) {
            q += 8; // 未压缩大小在前，这里用不到
          }
          if (compressedSize === 0xffffffff && q + 8 <= qEnd) {
            compressedSize = Number(cd.readBigUInt64LE(q));
            q += 8;
          }
          if (localHeaderOffset === 0xffffffff && q + 8 <= qEnd) {
            localHeaderOffset = Number(cd.readBigUInt64LE(q));
          }
          break;
        }
        p += 4 + length;
      }
    }

    entries.push({
      method,
      compressedSize,
      localHeaderOffset,
      name: cd.toString('utf8', nameStart, nameStart + nameLength),
    });
    offset = nameStart + nameLength + extraLength + commentLength;
  }

  return entries;
}

async function readZip64Directory(
  source: ByteSource,
  eocdOffset: number
): Promise<{ count: number; size: number; offset: number } | undefined> {
  const locatorOffset = eocdOffset - 20;
  if (locatorOffset < 0) {
    return undefined;
  }
  const locator = await source.read(locatorOffset, 20);
  if (locator.length < 20 || locator.readUInt32LE(0) !== EOCD64_LOCATOR_SIG) {
    return undefined;
  }
  const recordOffset = Number(locator.readBigUInt64LE(8));
  const record = await source.read(recordOffset, 56);
  if (record.length < 56 || record.readUInt32LE(0) !== EOCD64_SIG) {
    throw new Error('zip64 中央目录损坏');
  }
  return {
    count: Number(record.readBigUInt64LE(32)),
    size: Number(record.readBigUInt64LE(40)),
    offset: Number(record.readBigUInt64LE(48)),
  };
}

/** 读取条目压缩数据的起始偏移；本地头只读一次，结果缓存在条目上 */
async function entryDataOffset(source: ByteSource, entry: ZipEntry): Promise<number> {
  if (entry.dataOffset !== undefined) {
    return entry.dataOffset;
  }
  const header = await source.read(entry.localHeaderOffset, 30);
  if (header.length < 30 || header.readUInt32LE(0) !== LOCAL_SIG) {
    throw new Error(`zip 条目损坏: ${entry.name}`);
  }
  entry.dataOffset =
    entry.localHeaderOffset + 30 + header.readUInt16LE(26) + header.readUInt16LE(28);
  return entry.dataOffset;
}

/** 条目的本地头最多 30 字节，名字和扩展字段通常远小于该值 */
const PREFIX_BYTES = 256;

/**
 * 读取条目开头的一段压缩数据。首次访问时把本地头和这段数据合并成一次读取，
 * 之后的访问直接用缓存的偏移。
 */
async function readEntryHeadBuffer(
  source: ByteSource,
  entry: ZipEntry,
  maxBytes: number
): Promise<Buffer> {
  const length = Math.max(0, Math.min(entry.compressedSize, maxBytes));
  if (entry.dataOffset !== undefined) {
    return source.read(entry.dataOffset, length);
  }

  const prefixLength = Math.min(
    Math.max(0, source.size - entry.localHeaderOffset),
    30 + PREFIX_BYTES + length
  );
  const prefix = await source.read(entry.localHeaderOffset, prefixLength);
  if (prefix.length < 30 || prefix.readUInt32LE(0) !== LOCAL_SIG) {
    throw new Error(`zip 条目损坏: ${entry.name}`);
  }
  const dataOffset =
    entry.localHeaderOffset + 30 + prefix.readUInt16LE(26) + prefix.readUInt16LE(28);
  entry.dataOffset = dataOffset;

  const start = dataOffset - entry.localHeaderOffset;
  if (start + length <= prefix.length) {
    return prefix.subarray(start, start + length);
  }
  return source.read(dataOffset, length);
}

/** 读取条目的压缩数据（未解压） */
export async function readZipEntryRaw(source: ByteSource, entry: ZipEntry): Promise<Buffer> {
  const start = await entryDataOffset(source, entry);
  if (start + entry.compressedSize > source.size) {
    throw new Error(`zip 条目越界: ${entry.name}`);
  }
  return source.read(start, entry.compressedSize);
}

/** 按中央目录信息解压单个条目 */
export async function readZipEntryData(source: ByteSource, entry: ZipEntry): Promise<Buffer> {
  const raw = await readZipEntryRaw(source, entry);

  if (entry.method === 0) {
    return raw;
  }
  if (entry.method === 8) {
    return zlib.inflateRawSync(raw);
  }
  throw new Error(`不支持的压缩方式: ${entry.method}`);
}

/** 只解出条目开头的一小段（webp 头即可），用于在图片加载前获取尺寸 */
export async function readZipEntryHead(
  source: ByteSource,
  entry: ZipEntry,
  maxBytes: number
): Promise<Buffer> {
  if (entry.method === 0) {
    return readEntryHeadBuffer(source, entry, maxBytes);
  }
  if (entry.method === 8) {
    // webp 头只有 30 字节，先读 1KB 压缩数据即可；不够再补读
    const first = await readEntryHeadBuffer(source, entry, 1024);
    const head = inflateHead(first, maxBytes);
    if (head.length >= maxBytes || first.length >= entry.compressedSize) {
      return head;
    }
    return inflateHead(await readEntryHeadBuffer(source, entry, 4096), maxBytes);
  }
  return Buffer.alloc(0);
}

/** 截断的压缩流用 Z_SYNC_FLUSH 取回已解出的部分 */
function inflateHead(raw: Buffer, maxBytes: number): Buffer {
  try {
    return zlib
      .inflateRawSync(raw, { finishFlush: zlib.constants.Z_SYNC_FLUSH })
      .subarray(0, maxBytes);
  } catch {
    return Buffer.alloc(0);
  }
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
