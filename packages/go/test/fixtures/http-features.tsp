using TypeSpec.Http.Streams;
using SSE;
using Events;

@service namespace Shop;

model Pet { id: int64; name: string; }
model Filter { species: string; max?: int32; }

@events union Feed {
  pet: Pet,
  @Events.contentType("text/plain") note: string,
  @Events.contentType("text/plain") @terminalEvent "[done]",
}

model Upload { photo: HttpPart<File>; pet: HttpPart<Pet>; count: HttpPart<int32>; tags?: HttpPart<string>[] }
model Bundle { caption: HttpPart<string>; photo: HttpPart<File> }
model LinkPage { @pageItems items: Pet[]; @nextLink next?: string; }
model TokenPage { @pageItems items: Pet[]; @continuationToken nextToken?: string; }
model ItemsPage { @pageItems items: Pet[]; }
@error model Conflict { @statusCode _: 409; reason: string; }

@route("/shop") interface Shop {
  @get @route("/params/{ids}") params(
    @path ids: int32[],
    @query(#{ explode: true }) tags: string[],
    @query csv?: string[],
    @header("x-list") list?: string[],
    @cookie session: string,
    @query filter: Filter,
  ): { ids: int32[]; tags: string[]; csv: string[]; list: string[]; session: string; species: string };
  @post @route("/pets") create(@body pet: Pet): { @statusCode _: 201; @header location: string; @header("x-count") count?: int32; @body pet: Pet } | { @statusCode _: 200; @body pet: Pet } | Conflict;
  @delete @route("/pets/{id}") remove(@path id: int64): { @statusCode _: 204 } | { @statusCode _: 202; @header("x-job") job: string };
  @post @route("/text") echoText(@header contentType: "text/plain", @body value: string): { @header contentType: "text/plain"; @body value: string };
  @get @route("/number") number(): { @header contentType: "text/plain"; @body value: int32 };
  @post @route("/bytes") echoBytes(@header contentType: "application/octet-stream", @body data: bytes): { @header contentType: "application/octet-stream"; @body data: bytes };
  @put @route("/file") putFile(@bodyRoot file: File): { name: string; type: string; size: int32 };
  @get @route("/file") getFile(): File;
  @post @route("/upload") upload(@header contentType: "multipart/form-data", @multipartBody body: Upload): { name: string; size: int32; pet: Pet; count: int32; tags: string[] };
  @get @route("/bundle") bundle(): { @header contentType: "multipart/form-data"; @multipartBody body: Bundle };
  @get @route("/feed") feed(@query fail?: int32): SSEStream<Feed>;
  @get @route("/raw-sse") rawSse(): { @header contentType: "text/event-stream"; @body body: string };
  @post @route("/ingest") ingest(...JsonlStream<Pet>): { names: string[] };
  @get @route("/export") export(): JsonlStream<Pet>;
  @post @route("/upper") upper(...HttpStream<string, "text/plain">): HttpStream<string, "text/plain">;
  @get @route("/either") either(@query kind: string): { @statusCode _: 200; @header contentType: "application/octet-stream"; @body data: bytes } | { @statusCode _: 200; @body pet: Pet } | { @statusCode _: 200; @header contentType: "text/plain"; @body note: string };
  @post @route("/pair") pair(@header contentType: "multipart/mixed", @multipartBody body: [HttpPart<string, #{ name: "caption" }>, HttpPart<File>, HttpPart<Pet>]): { @header contentType: "multipart/mixed"; @multipartBody body: [HttpPart<string, #{ name: "caption" }>, HttpPart<File>, HttpPart<Pet>] };
  @list @get @route("/links") listByLink(@query page?: int32): LinkPage;
  @list @get @route("/tokens") listByToken(@query @continuationToken token?: string): TokenPage;
  @list @get @route("/offset") listByOffset(@query @offset offset?: int32, @query @pageSize limit?: int32): ItemsPage;
}

model PartnerKey is ApiKeyAuth<ApiKeyLocation.header, "X-Partner">;
model QueryKey is ApiKeyAuth<ApiKeyLocation.query, "key">;
#suppress "@abhigyakrishna/tspgen-core/unsupported-auth-scheme" "custom"
model SignatureAuth { type: Http.AuthType.http; scheme: "Signature"; }

@useAuth(BearerAuth)
@route("/secure") interface Secure {
  @get @route("/secret") secret(): { message: string };
  @get @route("/public") @useAuth(NoAuth) open(): { message: string };
  @get @route("/optional") @useAuth(BearerAuth | NoAuth) optional(): { message: string };
  @get @route("/either") @useAuth(BearerAuth | PartnerKey) either(): { message: string };
  @get @route("/both") @useAuth([BearerAuth, PartnerKey]) both(): { message: string };
  @get @route("/basic") @useAuth(BasicAuth) basic(): { message: string };
  @get @route("/query") @useAuth(QueryKey) query(): { message: string };
  @get @route("/signed") @useAuth(SignatureAuth) signed(): { message: string };
  @post @route("/echo") echo(@body pet: Pet): Pet;
}
