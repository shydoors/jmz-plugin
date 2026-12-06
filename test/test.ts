import * as assert from 'node:assert/strict';
import * as crypto from 'node:crypto';
import { test } from 'node:test';
import * as zlib from 'node:zlib';
import {
  BufferSource,
  ByteSource,
  readZipEntries,
  readZipEntryData,
  readZipEntryHead,
  webpDimensions,
} from '../src/zip';

interface EntrySpec {
  name: string;
  data: Buffer;
  method: 0 | 8;
}

/** 生成一个最小可用的 zip 包，支持可选 zip64 目录 */
function buildZip(specs: EntrySpec[], zip64 = false): Buffer {
  const parts: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;

  for (const spec of specs) {
    const payload = spec.method === 8 ? zlib.deflateRawSync(spec.data) : spec.data;
    const name = Buffer.from(spec.name, 'utf8');

    const local = Buffer.alloc(30 + name.length);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(spec.method, 8);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(spec.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    name.copy(local, 30);
    parts.push(local, payload);

    const central = Buffer.alloc(46 + name.length);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(spec.method, 10);
    central.writeUInt32LE(payload.length, 20);
    central.writeUInt32LE(spec.data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    name.copy(central, 46);
    centrals.push(central);

    offset += local.length + payload.length;
  }

  const cd = Buffer.concat(centrals);
  parts.push(cd);

  if (zip64) {
    const eocd64 = Buffer.alloc(56);
    eocd64.writeUInt32LE(0x06064b50, 0);
    eocd64.writeBigUInt64LE(44n, 4);
    eocd64.writeUInt16LE(45, 12);
    eocd64.writeUInt16LE(45, 14);
    eocd64.writeBigUInt64LE(BigInt(specs.length), 24);
    eocd64.writeBigUInt64LE(BigInt(specs.length), 32);
    eocd64.writeBigUInt64LE(BigInt(cd.length), 40);
    eocd64.writeBigUInt64LE(BigInt(offset), 48);
    parts.push(eocd64);

    const locator = Buffer.alloc(20);
    locator.writeUInt32LE(0x07064b50, 0);
    locator.writeBigUInt64LE(BigInt(offset + cd.length), 8);
    locator.writeUInt32LE(1, 16);
    parts.push(locator);

    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0xffff, 8);
    eocd.writeUInt16LE(0xffff, 10);
    eocd.writeUInt32LE(0xffffffff, 12);
    eocd.writeUInt32LE(0xffffffff, 16);
    parts.push(eocd);
  } else {
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(specs.length, 8);
    eocd.writeUInt16LE(specs.length, 10);
    eocd.writeUInt32LE(cd.length, 12);
    eocd.writeUInt32LE(offset, 16);
    parts.push(eocd);
  }

  return Buffer.concat(parts);
}

type WebpKind = 'VP8L' | 'VP8 ' | 'VP8X';

/** 生成带正确宽高的最小 webp 头，供尺寸解析测试 */
function webp(width: number, height: number, kind: WebpKind): Buffer {
  const b = Buffer.alloc(64);
  b.write('RIFF', 0, 'ascii');
  b.writeUInt32LE(56, 4);
  b.write('WEBP', 8, 'ascii');

  if (kind === 'VP8L') {
    b.write('VP8L', 12, 'ascii');
    b.writeUInt32LE(44, 16);
    b[20] = 0x2f;
    b.writeUInt32LE(((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14), 21);
  } else if (kind === 'VP8 ') {
    b.write('VP8 ', 12, 'ascii');
    b.writeUInt32LE(44, 16);
    b[23] = 0x9d;
    b[24] = 0x01;
    b[25] = 0x2a;
    b.writeUInt16LE(width & 0x3fff, 26);
    b.writeUInt16LE(height & 0x3fff, 28);
  } else {
    b.write('VP8X', 12, 'ascii');
    b.writeUInt32LE(10, 16);
    const w = width - 1;
    const h = height - 1;
    b[24] = w & 0xff;
    b[25] = (w >> 8) & 0xff;
    b[26] = (w >> 16) & 0xff;
    b[27] = h & 0xff;
    b[28] = (h >> 8) & 0xff;
    b[29] = (h >> 16) & 0xff;
  }

  return b;
}

class CountingSource implements ByteSource {
  reads = 0;

  constructor(private readonly inner: ByteSource) {}

  get size(): number {
    return this.inner.size;
  }

  read(offset: number, length: number): Promise<Buffer> {
    this.reads++;
    return this.inner.read(offset, length);
  }
}

test('解析条目并读出尺寸与数据', async () => {
  const cases = [
    { name: '00002.webp', width: 120, height: 240, kind: 'VP8L' as WebpKind, method: 8 as const },
    { name: '00001.webp', width: 100, height: 200, kind: 'VP8 ' as WebpKind, method: 0 as const },
    { name: '00003.webp', width: 300, height: 400, kind: 'VP8X' as WebpKind, method: 8 as const },
  ];
  const specs: EntrySpec[] = cases.map((item) => ({
    name: item.name,
    data: webp(item.width, item.height, item.kind),
    method: item.method,
  }));

  const source = new BufferSource(buildZip(specs));
  const entries = await readZipEntries(source);
  assert.equal(entries.length, specs.length);

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    assert.equal(entry.name, specs[i].name);
    assert.equal(entry.method, specs[i].method);
    assert.deepEqual(webpDimensions(await readZipEntryHead(source, entry, 64)), {
      width: cases[i].width,
      height: cases[i].height,
    });
    assert.ok((await readZipEntryData(source, entry)).equals(specs[i].data));
  }
});

test('本地头只读一次，翻页只读数据', async () => {
  const specs: EntrySpec[] = [
    { name: '00001.webp', data: webp(10, 20, 'VP8L'), method: 0 },
    { name: '00002.webp', data: webp(30, 40, 'VP8 '), method: 8 },
  ];
  const source = new CountingSource(new BufferSource(buildZip(specs)));

  const entries = await readZipEntries(source);
  // 尾部 EOCD + 中央目录
  assert.equal(source.reads, 2);

  for (const entry of entries) {
    await readZipEntryHead(source, entry, 64);
  }
  // 每个条目一次合并读取（本地头 + 开头数据）
  assert.equal(source.reads, 2 + entries.length);

  for (const entry of entries) {
    await readZipEntryData(source, entry);
  }
  // 偏移已缓存，每个条目只剩一次数据读取
  assert.equal(source.reads, 2 + entries.length * 2);
});

test('解析 zip64 目录', async () => {
  const specs: EntrySpec[] = [
    { name: '00001.webp', data: webp(11, 22, 'VP8L'), method: 0 },
    { name: '00002.webp', data: webp(33, 44, 'VP8L'), method: 8 },
  ];
  const source = new BufferSource(buildZip(specs, true));
  const entries = await readZipEntries(source);

  assert.equal(entries.length, 2);
  assert.deepEqual(webpDimensions(await readZipEntryHead(source, entries[1], 64)), {
    width: 33,
    height: 44,
  });
  assert.ok((await readZipEntryData(source, entries[1])).equals(specs[1].data));
});

test('deflate 大条目只需一次 1KB 读取即可拿到尺寸', async () => {
  const payload = Buffer.concat([webp(1233, 2345, 'VP8L'), crypto.randomBytes(200 * 1024 - 64)]);
  const specs: EntrySpec[] = [{ name: '00001.webp', data: payload, method: 8 }];
  const source = new CountingSource(new BufferSource(buildZip(specs)));
  const entries = await readZipEntries(source);

  const before = source.reads;
  const dim = webpDimensions(await readZipEntryHead(source, entries[0], 64));
  assert.deepEqual(dim, { width: 1233, height: 2345 });
  assert.equal(source.reads - before, 1);
});

test('超长文件名仍能正确定位数据', async () => {
  const name = 'long-' + 'x'.repeat(400) + '.webp';
  const specs: EntrySpec[] = [{ name, data: webp(77, 88, 'VP8L'), method: 0 }];
  const source = new BufferSource(buildZip(specs));
  const [entry] = await readZipEntries(source);

  assert.equal(entry.name, name);
  assert.deepEqual(webpDimensions(await readZipEntryHead(source, entry, 64)), {
    width: 77,
    height: 88,
  });
  assert.ok((await readZipEntryData(source, entry)).equals(specs[0].data));
});

test('非 zip 数据会报错', async () => {
  const source = new BufferSource(Buffer.alloc(64));
  await assert.rejects(readZipEntries(source), /不是有效的 zip 文件/);
});
