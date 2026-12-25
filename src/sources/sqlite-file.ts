import { open, type FileHandle } from "node:fs/promises";

/** A column of a row; only the types the meter needs are told apart. */
export type Value = number | string | Buffer | null;

export interface TableRow {
  rowId: number;
  values: Value[];
}

export interface Table {
  name: string;
  rootPage: number;
  columns: string[];
}

const WAL_HEADER_BYTES = 32;
const FRAME_HEADER_BYTES = 24;
/** The last bit of the magic number says in which byte order the checksums were calculated. */
const WAL_MAGIC = 0x377f0682;

const TABLE_INTERIOR = 0x05;
const TABLE_LEAF = 0x0d;

/** Deeper than any real table, so that a damaged file cannot loop forever. */
const MAX_DEPTH = 40;

/** Bytes read at a time from the database file. */
const BLOCK_BYTES = 256 * 1024;
const MAX_CACHED_BLOCKS = 16;

/** The changes a write-ahead log holds that are not in the database file yet. */
interface Wal {
  file: FileHandle;
  pageBytes: number;
  /** Where the newest saved version of each page starts in the log. */
  pages: Map<number, number>;
}

/**
 * Reads tables of a SQLite database as plain bytes, without SQLite. The databases belong to an app that is
 * running and writing to them: this way the meter takes no lock, leaves no file beside them, and works with
 * every version of Node.js the editor brings. The format is https://www.sqlite.org/fileformat2.html
 */
export class SqliteFile {
  private readonly file: FileHandle;
  private readonly wal: Wal | undefined;
  private readonly pageBytes: number;
  /** The bytes of a page that hold data; an extension can reserve some at the end. */
  private readonly usableBytes: number;
  private readonly blocks = new Map<number, Buffer>();

  private constructor(file: FileHandle, wal: Wal | undefined, pageBytes: number, reservedBytes: number) {
    this.file = file;
    this.wal = wal;
    this.pageBytes = pageBytes;
    this.usableBytes = pageBytes - reservedBytes;
  }

  static async open(path: string): Promise<SqliteFile> {
    const file = await open(path, "r");
    let wal: Wal | undefined;
    try {
      wal = await openWal(`${path}-wal`);
      // The first page may be newer in the log, or only be there.
      const start = wal?.pages.get(1);
      const header = await readBytes(start === undefined ? file : wal!.file, start ?? 0, 100);
      if (header.length < 100 || header.toString("latin1", 0, 15) !== "SQLite format 3") {
        throw new Error("not a SQLite database");
      }
      const declared = header.readUInt16BE(16);
      return new SqliteFile(file, wal, declared === 1 ? 65536 : declared, header[20] ?? 0);
    } catch (error) {
      await file.close();
      await wal?.file.close();
      throw error;
    }
  }

  async close(): Promise<void> {
    await this.file.close();
    await this.wal?.file.close();
  }

  async readTables(): Promise<Table[]> {
    const tables: Table[] = [];
    for await (const { values } of this.walk(1, -Infinity, 0)) {
      const [type, name, , rootPage, sql] = values;
      if (type === "table" && typeof name === "string" && typeof rootPage === "number" && typeof sql === "string") {
        tables.push({ name, rootPage, columns: readColumnNames(sql) });
      }
    }
    return tables;
  }

  async findTable(name: string): Promise<Table | undefined> {
    return (await this.readTables()).find((table) => table.name === name);
  }

  /** The rows whose id is at least `fromRowId`, in the order of their ids. */
  rows(table: Table, fromRowId: number): AsyncGenerator<TableRow> {
    return this.walk(table.rootPage, fromRowId, 0);
  }

  private async *walk(pageNumber: number, fromRowId: number, depth: number): AsyncGenerator<TableRow> {
    if (depth > MAX_DEPTH) throw new Error("damaged table");
    const page = await this.readPage(pageNumber);
    const { type, cellCount, start } = readPageHeader(page, pageNumber);
    const pointers = start + (type === TABLE_INTERIOR ? 12 : 8);
    for (let index = 0; index < cellCount; index++) {
      const cell = page.readUInt16BE(pointers + 2 * index);
      if (type === TABLE_INTERIOR) {
        // Every id under a child is at most the cell's key.
        const [key] = readVarint(page, cell + 4);
        if (key >= fromRowId) yield* this.walk(page.readUInt32BE(cell), fromRowId, depth + 1);
        continue;
      }
      const [size, afterSize] = readVarint(page, cell);
      const [rowId, payloadStart] = readVarint(page, afterSize);
      if (rowId < fromRowId) continue;
      yield { rowId, values: readRecord(await this.readPayload(page, payloadStart, size)) };
    }
    if (type === TABLE_INTERIOR) yield* this.walk(page.readUInt32BE(start + 8), fromRowId, depth + 1);
  }

  /** A row's bytes: the start is on its page, the rest in a chain of overflow pages. */
  private async readPayload(page: Buffer, start: number, size: number): Promise<Buffer> {
    const usable = this.usableBytes;
    const maxLocal = usable - 35;
    if (size <= maxLocal) return page.subarray(start, start + size);
    const minLocal = Math.floor(((usable - 12) * 32) / 255) - 23;
    const fitted = minLocal + ((size - minLocal) % (usable - 4));
    const local = fitted <= maxLocal ? fitted : minLocal;

    const payload = Buffer.allocUnsafe(size);
    page.copy(payload, 0, start, start + local);
    let filled = local;
    let next = page.readUInt32BE(start + local);
    while (filled < size) {
      if (next === 0) throw new Error("damaged row");
      const overflow = await this.readPage(next);
      next = overflow.readUInt32BE(0);
      filled += overflow.copy(payload, filled, 4, Math.min(usable, 4 + size - filled));
    }
    return payload;
  }

  private async readPage(pageNumber: number): Promise<Buffer> {
    const inWal = this.wal?.pages.get(pageNumber);
    if (inWal !== undefined && this.wal) return readPageAt(this.wal.file, inWal, this.pageBytes);
    if (pageNumber < 1) throw new Error("damaged page number");
    // Pages of a row usually follow each other, so read many at a time.
    const position = (pageNumber - 1) * this.pageBytes;
    const blockNumber = Math.floor(position / BLOCK_BYTES);
    let block = this.blocks.get(blockNumber);
    if (!block) {
      block = await readBytes(this.file, blockNumber * BLOCK_BYTES, BLOCK_BYTES);
      if (this.blocks.size >= MAX_CACHED_BLOCKS) this.blocks.delete(this.blocks.keys().next().value ?? -1);
      this.blocks.set(blockNumber, block);
    }
    const start = position - blockNumber * BLOCK_BYTES;
    const page = block.subarray(start, start + this.pageBytes);
    if (page.length < this.pageBytes) throw new Error("page is missing");
    return page;
  }
}

/** Something that differs whenever the write-ahead log gained rows, or undefined when there is no log. */
export async function readWalVersion(path: string): Promise<string | undefined> {
  const file = await open(`${path}-wal`, "r").catch(() => undefined);
  if (!file) return undefined;
  try {
    const header = await readBytes(file, 0, WAL_HEADER_BYTES);
    if (header.length < WAL_HEADER_BYTES) return "empty";
    const salts = header.subarray(16, 24);
    const frameBytes = FRAME_HEADER_BYTES + header.readUInt32BE(8);
    // The log is reused from its start without shrinking, so its size alone says nothing. Frames of this
    // round carry its salts and come first: find the last one by halving.
    const { size } = await file.stat();
    let low = 0;
    let high = Math.floor((size - WAL_HEADER_BYTES) / frameBytes);
    while (low < high) {
      const middle = (low + high) >> 1;
      const frame = await readBytes(file, WAL_HEADER_BYTES + middle * frameBytes, FRAME_HEADER_BYTES);
      if (frame.length === FRAME_HEADER_BYTES && frame.subarray(8, 16).equals(salts)) low = middle + 1;
      else high = middle;
    }
    return `${salts.toString("hex")}:${low}`;
  } finally {
    await file.close();
  }
}

/** The log's saved changes. A damaged, unfinished or outdated part at its end is left out. */
async function openWal(path: string): Promise<Wal | undefined> {
  const file = await open(path, "r").catch(() => undefined);
  if (!file) return undefined;
  try {
    const { size } = await file.stat();
    const log = await readBytes(file, 0, size);
    const magic = log.length >= WAL_HEADER_BYTES ? log.readUInt32BE(0) : 0;
    if (magic !== WAL_MAGIC && magic !== WAL_MAGIC + 1) {
      await file.close();
      return undefined;
    }
    const pageBytes = log.readUInt32BE(8);
    const sum = createChecksum(log, magic === WAL_MAGIC);
    let checksum = sum([0, 0], 0, 24);
    const pages = new Map<number, number>();
    let unsaved: [page: number, start: number][] = [];
    const frameBytes = FRAME_HEADER_BYTES + pageBytes;
    for (let frame = WAL_HEADER_BYTES; frame + frameBytes <= log.length; frame += frameBytes) {
      const isThisRound = log.compare(log, 16, 24, frame + 8, frame + 16) === 0;
      if (!isThisRound) break;
      checksum = sum(checksum, frame, 8);
      checksum = sum(checksum, frame + FRAME_HEADER_BYTES, pageBytes);
      if (checksum[0] !== log.readUInt32BE(frame + 16) || checksum[1] !== log.readUInt32BE(frame + 20)) break;
      unsaved.push([log.readUInt32BE(frame), frame + FRAME_HEADER_BYTES]);
      // The last frame of a transaction carries the size of the database, the others 0.
      if (log.readUInt32BE(frame + 4) > 0) {
        for (const [page, start] of unsaved) pages.set(page, start);
        unsaved = [];
      }
    }
    return { file, pageBytes, pages };
  } catch (error) {
    await file.close();
    throw error;
  }
}

function createChecksum(log: Buffer, isLittleEndian: boolean) {
  const view = new DataView(log.buffer, log.byteOffset, log.byteLength);
  return ([first, second]: [number, number], start: number, length: number): [number, number] => {
    for (let position = start; position < start + length; position += 8) {
      first = (first + view.getUint32(position, isLittleEndian) + second) >>> 0;
      second = (second + view.getUint32(position + 4, isLittleEndian) + first) >>> 0;
    }
    return [first, second];
  };
}

async function readBytes(file: FileHandle, position: number, length: number): Promise<Buffer> {
  const buffer = Buffer.allocUnsafe(length);
  let filled = 0;
  while (filled < length) {
    const { bytesRead } = await file.read(buffer, filled, length - filled, position + filled);
    if (bytesRead === 0) break;
    filled += bytesRead;
  }
  return buffer.subarray(0, filled);
}

async function readPageAt(file: FileHandle, position: number, pageBytes: number): Promise<Buffer> {
  const page = await readBytes(file, position, pageBytes);
  if (page.length < pageBytes) throw new Error("page is missing");
  return page;
}

function readPageHeader(page: Buffer, pageNumber: number) {
  // The first page starts with the header of the file.
  const start = pageNumber === 1 ? 100 : 0;
  const type = page[start];
  if (type !== TABLE_INTERIOR && type !== TABLE_LEAF) throw new Error("not a page of a table");
  return { type, cellCount: page.readUInt16BE(start + 3), start };
}

/** SQLite's number of 1 to 9 bytes, highest bits first, and where it ends. */
function readVarint(buffer: Buffer, position: number): [value: number, end: number] {
  let value = 0;
  for (let index = 0; index < 8; index++) {
    const byte = buffer[position + index];
    if (byte === undefined) throw new Error("damaged number");
    value = value * 128 + (byte & 0x7f);
    if (byte < 0x80) return [value, position + index + 1];
  }
  return [value * 256 + (buffer[position + 8] ?? 0), position + 9];
}

function readRecord(payload: Buffer): Value[] {
  const [headerBytes, firstType] = readVarint(payload, 0);
  const values: Value[] = [];
  let header = firstType;
  let body = headerBytes;
  while (header < headerBytes) {
    const [type, next] = readVarint(payload, header);
    header = next;
    const [value, length] = readValue(payload, body, type);
    values.push(value);
    body += length;
  }
  return values;
}

const INTEGER_BYTES = [0, 1, 2, 3, 4, 6, 8];

function readValue(payload: Buffer, position: number, type: number): [value: Value, length: number] {
  if (type === 0) return [null, 0];
  if (type <= 6) {
    const length = INTEGER_BYTES[type] ?? 0;
    // Node.js reads integers of up to 6 bytes directly.
    return [length === 8 ? Number(payload.readBigInt64BE(position)) : payload.readIntBE(position, length), length];
  }
  if (type === 7) return [payload.readDoubleBE(position), 8];
  if (type === 8 || type === 9) return [type - 8, 0];
  if (type < 12) throw new Error("damaged value");
  const length = Math.floor((type - 12) / 2);
  const bytes = payload.subarray(position, position + length);
  return [type % 2 === 0 ? bytes : bytes.toString("utf8"), length];
}

/** The column names of a CREATE TABLE statement, in the order the values are stored. */
export function readColumnNames(sql: string): string[] {
  const names: string[] = [];
  let depth = 0;
  let quote = "";
  let definition = "";
  const add = () => {
    const match = /^\s*(?:"((?:[^"]|"")+)"|`((?:[^`]|``)+)`|\[([^\]]+)\]|([^\s(]+))/.exec(definition);
    const name = match?.[1] ?? match?.[2] ?? match?.[3] ?? match?.[4];
    // Rules for the whole table come after the columns.
    const isRule = match?.[4] !== undefined && /^(constraint|primary|unique|check|foreign)$/i.test(match[4]);
    if (name && !isRule) names.push(name);
    definition = "";
  };
  for (const character of sql) {
    if (quote) {
      if (character === quote) quote = "";
    } else if (character === "[") {
      quote = "]";
    } else if (character === '"' || character === "'" || character === "`") {
      quote = character;
    } else if (character === "(") {
      depth++;
      if (depth === 1) {
        definition = "";
        continue;
      }
    } else if (character === ")") {
      depth--;
      if (depth === 0) {
        add();
        break;
      }
    } else if (character === "," && depth === 1) {
      add();
      continue;
    }
    definition += character;
  }
  return names;
}
