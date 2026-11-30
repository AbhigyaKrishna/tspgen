import "@typespec/http";

using Http;

/** Exact large numbers: int64/uint64/integer/numeric/decimal beyond a JavaScript number (`big-numbers` option). */
@service
namespace BigNumbers;

model Account {
  id: int64;
  balance: decimal;
  ratio: numeric;
  total: integer;
  @maxValue(18446744073709551615) count: uint64;
  ids: int64[];
  limits: Record<int64>;
  @encode(string) code: int64;
  small: int32;
  share?: float64;
}

@route("/accounts")
interface Accounts {
  @get @route("/{id}") read(@path id: int64, @query after?: int64, @header("x-total") total?: int64): Account;
  @post create(@body account: Account): { @statusCode _: 201; @header("x-id") id: int64; @body account: Account };
  @get @route("/count") count(): int64;
}
