@service namespace E;
model Event {
  @encode(DateTimeKnownEncoding.rfc7231) httpDate: utcDateTime;
  @encode(DateTimeKnownEncoding.unixTimestamp, int64) unix: utcDateTime;
  @encode(DateTimeKnownEncoding.unixTimestamp, int32) unixOptional?: utcDateTime;
  iso: duration;
  @encode(DurationKnownEncoding.seconds, float64) seconds: duration;
  @encode(DurationKnownEncoding.milliseconds, int64) millis: duration;
  @encode(BytesKnownEncoding.base64url) token: bytes;
  @encode(ArrayEncoding.pipeDelimited) tags: string[];
  @encode(ArrayEncoding.commaDelimited) counts?: int32[];
}
@route("/events") interface Events {
  @post create(@header @encode(DateTimeKnownEncoding.rfc7231) since: utcDateTime, @query @encode(ArrayEncoding.pipeDelimited) ids: int32[], @body event: Event): { @header @encode(DateTimeKnownEncoding.rfc7231) lastModified: utcDateTime; @body event: Event };
}