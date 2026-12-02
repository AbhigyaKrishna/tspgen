import "@typespec/http";

using Http;

/** Opt-in library mappings: UUID and email scalars, and OpenTelemetry-traced clients and servers. */
@service
namespace Directory;

@format("uuid")
scalar uuid extends string;

@format("email")
scalar email extends string;

model Member {
  id: uuid;
  email: email;
  manager?: uuid;
  aliases?: email[];
  team: uuid = "6f1c1a0e-2b6d-4c55-9b8e-0d3c4b1e2f70";
}

@route("/members")
interface Members {
  @get read(@path id: uuid): Member;
  @get list(@query(#{ explode: true }) ids?: uuid[]): Member[];
  @post create(@body member: Member): Member;
}
