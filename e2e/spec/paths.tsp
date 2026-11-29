import "@typespec/http";

using Http;

/** URI-template paths: optional parameters and reserved expansion, routed by every server target. */
@service
namespace Paths;

model Echo {
  a?: string;
  b?: int32;
  id?: string;
  path?: string;
}

@route("/paths")
interface Routes {
  @get @route("/opt/{id}") simple(@path id?: string): Echo;
  @get @route("/seg{/id}/x") segment(@path id?: string): Echo;
  @get @route("/files/{+path}") reserved(@path path: string): Echo;
  @get @route("/both/{a}{/b}") both(@path a: string, @path b?: int32): Echo;
}
