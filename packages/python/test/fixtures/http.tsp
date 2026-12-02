@service(#{ title: "Python Features" })
namespace Py;

enum Level {
  low: 1,
  high: 2,
}

enum Color {
  red,
  green,
}

/** A stored item. */
model Item {
  id: string;

  /** Its colour. */
  color?: Color = Color.green;

  level: Level;
  @encode(DateTimeKnownEncoding.rfc7231) seen: utcDateTime;
  @encode(DateTimeKnownEncoding.unixTimestamp, int64) stamp: utcDateTime;
  @encode("seconds", int32) ttl: duration;
  wait: duration;
  data: bytes;
  @encode(string) big: int64;
  day?: plainDate;
  tags?: string[];
  @pattern("^[a-z]+$") slug?: string;
  meta?: Record<int32>;
  nested?: Item | null;
  @encodedName("application/json", "class") klass?: string;
}

model Collar {
  size: int32;
}

model NameTag {
  text: string;
}

@discriminated(#{ envelope: "none", discriminatorPropertyName: "type" })
union Accessory {
  collar: Collar,
  tag: NameTag,
}

@discriminated
union Wrapped {
  collar: Collar,
  tag: NameTag,
}

@error
model Problem {
  code: string;
}

model User {
  user: string;
}

@route("/items")
@useAuth(NoAuth | BearerAuth)
interface Items {
  @get list(
    @query(#{ explode: true }) ids?: string[],
    @query colors?: Color[],
    @header("x-levels") levels?: Level[],
  ): Item[];

  @post create(@body item: Item):
    | {
        @statusCode _: 201;
        @header location: string;
        @body item: Item;
      }
    | {
        @statusCode _: 200;
        @body item: Item;
      }
    | Problem;

  @put @route("/{id}/note") note(
    @path id: string,
    @header contentType: "text/plain",
    @body note: string,
  ): {
    @header contentType: "text/plain";
    @body text: string;
  };

  @put @route("/{id}/blob") blob(
    @path id: string,
    @header contentType: "application/octet-stream",
    @body data: bytes,
  ): {
    @header contentType: "application/octet-stream";
    @body data: bytes;
  };

  @post @route("/accessory") accessory(@body accessory: Accessory): Wrapped;
}

@route("/secure")
@useAuth(BearerAuth | ApiKeyAuth<ApiKeyLocation.header, "x-api-key">)
interface Secure {
  @get me(): User;
  @useAuth(BasicAuth) @get @route("/basic") basic(): User;
}
