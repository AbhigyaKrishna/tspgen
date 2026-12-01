using TspGen;
@service namespace S;

@minLength(2) scalar Code extends string;
@encode(string) scalar BigId extends int64;
@encode(string) scalar Flag extends boolean;

enum Mixed { Text: "text", One: 1, Half: 1.5 }
@meta("go", #{ features: #{ `enum-unknown`: true } })
enum Lenient { Low: "low", Two: 2 }

model Inner { @minValue(1) count: int32; size?: int32 = 7; }
model Box<T> { value: T; }

model Tuples {
  pair: [string, int32];
  nested: [Inner, int32 | null];
  checked: [Code, boolean];
  list: [string, boolean][];
  optionalPair?: [string, string];
}

model Encoded {
  @encode(string) id: int64;
  @encode(string) small: int32;
  @encode(string) flag: boolean;
  @encode(string) ratio: float64;
  @encode(string) amount: decimal;
  @encode(string) big: integer;
  @encode(string) maybe?: uint64;
  @encode(string) nullable: int64 | null;
  ids: BigId[];
  byName: Record<BigId>;
  flags: Flag[];
  @encode(string) @minValue(10) bounded: int64;
  @encode(string) withDefault?: int64 = 7;
  generic: Box<BigId>;
}

union Choice { tup: [string, int32], mix: Mixed }
model Enums { mixed: Mixed; list: Mixed[]; maybe?: Mixed; lenient?: Lenient; choices?: Choice[]; }

model Holder { tuples: Tuples; encoded: Encoded; enums: Enums; }

@post op write(@body input: Holder): Holder;
