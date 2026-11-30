import "@typespec/http";

using Http;

/** TypeSpec 1.x paging (@list): next links, continuation tokens, offsets and page indexes the clients follow. */
@service
namespace Paging;

model Pet {
  id: int32;
  name: string;
}

model Links {
  @nextLink next?: string;
}

model LinkPage {
  @pageItems items: Pet[];
  links?: Links;
}

model TokenPage {
  @pageItems items: Pet[];
  @continuationToken nextToken?: string;
}

model ItemsPage {
  @pageItems items: Pet[];
}

@route("/pets")
interface Pets {
  /** Pages linked by absolute-path and absolute next links. */
  @list @get @route("/links") listByLink(@query page?: int32): LinkPage;

  /** Pages chained by a continuation token ("loop" repeats its token forever). */
  @list @get @route("/tokens") listByToken(@query @continuationToken token?: string, @query @pageSize limit?: int32): TokenPage;

  @list @get @route("/offset") listByOffset(@query @offset offset?: int32, @query @pageSize limit?: int32): ItemsPage;
  @list @get @route("/index") listByIndex(@query @pageIndex page?: int32): ItemsPage;
}
