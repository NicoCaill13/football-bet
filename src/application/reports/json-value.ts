/**
 * Typed reading of a JSON document produced outside the current process. Each error names the
 * exact field, so that a truncated or edited report is refused instead of giving wrong numbers.
 */
export class JsonValue {
  constructor(
    private readonly value: unknown,
    private readonly path: string,
  ) {}

  /** Parses a text; `name` is the root used in the error messages. */
  static parse(text: string, name: string): JsonValue {
    try {
      return new JsonValue(JSON.parse(text), name);
    } catch {
      throw new Error(`${name}: not a valid JSON document.`);
    }
  }

  field(name: string): JsonValue {
    return new JsonValue(this.object()[name], `${this.path}.${name}`);
  }

  string(): string {
    return typeof this.value === 'string' ? this.value : this.fail('a string');
  }

  number(): number {
    return Number.isFinite(this.value)
      ? (this.value as number)
      : this.fail('a number');
  }

  boolean(): boolean {
    return typeof this.value === 'boolean'
      ? this.value
      : this.fail('a boolean');
  }

  oneOf<T extends string>(allowed: readonly T[]): T {
    return (
      allowed.find((a) => a === this.value) ??
      this.fail(`one of ${allowed.join(', ')}`)
    );
  }

  array<T>(read: (item: JsonValue) => T): T[] {
    if (!Array.isArray(this.value)) return this.fail('an array');
    return this.value.map((item, i) =>
      read(new JsonValue(item, `${this.path}[${i}]`)),
    );
  }

  record<T>(read: (item: JsonValue) => T): Record<string, T> {
    return Object.fromEntries(
      Object.keys(this.object()).map((key) => [key, read(this.field(key))]),
    );
  }

  nullable<T>(read: (value: JsonValue) => T): T | null {
    return this.value === null ? null : read(this);
  }

  optional<T>(read: (value: JsonValue) => T): T | undefined {
    return this.value === undefined ? undefined : read(this);
  }

  private object(): Record<string, unknown> {
    return typeof this.value === 'object' &&
      this.value !== null &&
      !Array.isArray(this.value)
      ? (this.value as Record<string, unknown>)
      : this.fail('an object');
  }

  private fail(expected: string): never {
    throw new Error(`${this.path}: expected ${expected}.`);
  }
}
