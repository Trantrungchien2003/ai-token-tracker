/** One field of a message: a number, or the bytes of a text or of a message inside it. */
type Field = number | Buffer;

/**
 * Reads single fields of a protobuf message by their number, without its schema. Everything else in the
 * message, such as a prompt, is skipped without being decoded.
 */
export class Message {
  private readonly fields: Map<number, Field[]>;

  private constructor(fields: Map<number, Field[]>) {
    this.fields = fields;
  }

  /** The message, or undefined when the bytes are not one. */
  static from(bytes: Buffer): Message | undefined {
    const fields = readFields(bytes);
    return fields && new Message(fields);
  }

  /** The numbers of the fields that are there. */
  fieldNumbers(): number[] {
    return [...this.fields.keys()];
  }

  /** The number in a field, or 0 when it is missing: protobuf leaves out a 0. */
  number(field: number): number {
    const value = this.fields.get(field)?.[0];
    return typeof value === "number" ? value : 0;
  }

  /** All numbers of a repeated field, whether it is packed into one field or not. */
  numbers(field: number): number[] {
    return (this.fields.get(field) ?? []).flatMap((value) => {
      if (typeof value === "number") return [value];
      const numbers: number[] = [];
      for (let next = readNumber(value, 0); next; next = readNumber(value, next.end)) numbers.push(next.value);
      return numbers;
    });
  }

  text(field: number): string {
    const value = this.fields.get(field)?.[0];
    return Buffer.isBuffer(value) ? value.toString("utf8") : "";
  }

  message(field: number): Message | undefined {
    const value = this.fields.get(field)?.[0];
    return Buffer.isBuffer(value) ? Message.from(value) : undefined;
  }

  messages(field: number): Message[] {
    return (this.fields.get(field) ?? []).flatMap((value) => {
      const message = Buffer.isBuffer(value) ? Message.from(value) : undefined;
      return message ? [message] : [];
    });
  }
}

/** A number of any length, lowest bits first, and where it ends. */
function readNumber(bytes: Buffer, start: number): { value: number; end: number } | undefined {
  let value = 0;
  let scale = 1;
  for (let position = start; position < bytes.length; position++) {
    const byte = bytes[position] ?? 0;
    value += (byte & 0x7f) * scale;
    if (byte < 0x80) return { value, end: position + 1 };
    scale *= 128;
  }
  return undefined;
}

/** The fields of a message by number, or undefined when the bytes are not a message. */
function readFields(bytes: Buffer): Map<number, Field[]> | undefined {
  const fields = new Map<number, Field[]>();
  let position = 0;
  while (position < bytes.length) {
    const tag = readNumber(bytes, position);
    if (!tag) return undefined;
    const wireType = tag.value % 8;
    // Fixed-size numbers are never token counts.
    if (wireType === 1 || wireType === 5) {
      position = tag.end + (wireType === 1 ? 8 : 4);
      continue;
    }
    const number = readNumber(bytes, tag.end);
    if (!number || (wireType !== 0 && wireType !== 2)) return undefined;
    let field: Field = number.value;
    position = number.end;
    if (wireType === 2) {
      position += number.value;
      if (position > bytes.length) return undefined;
      field = bytes.subarray(number.end, position);
    }
    const id = Math.floor(tag.value / 8);
    const known = fields.get(id);
    if (known) known.push(field);
    else fields.set(id, [field]);
  }
  return fields;
}
