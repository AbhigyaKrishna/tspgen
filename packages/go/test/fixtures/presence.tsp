@service namespace S;

model Inner { @minLength(2) name: string; }
model Patch {
  label?: string | null;
  @minLength(2) code?: string | null;
  inner?: Inner | null;
  items?: int32[] | null;
  @encode(string) count?: int64 | null;
  plain?: string;
  required: string | null;
}
model Wrapper<T> { value?: T | null; }
model Holder { patch: Patch; wrapped: Wrapper<int32>; }

@post op write(@body input: Holder): Holder;
