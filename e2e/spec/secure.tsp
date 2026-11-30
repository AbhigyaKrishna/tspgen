import "@typespec/http";
import "@typespec/events";
import "@typespec/sse";
import "@abhigyakrishna/tspgen-kotlin";

using Http;
using TspGen;

// Generated auth (Kotlin-only): a second service whose routes get authenticate(...) wrappers from @useAuth.
// Compiled with kotlin/config/kotlin.tsp (DSL routing) and on its own with config/secure-resources.yaml and
// config/secure-nest.yaml, each into its own package; PartnerKey is mapped through auth-providers.
@service(#{ title: "Secure Store" })
@useAuth(BearerAuth)
namespace SecureStore {
  model Greeting {
    message: string;
  }

  model PartnerKey is ApiKeyAuth<ApiKeyLocation.header, "X-Partner">;

  /**
   * A custom http scheme (an `X-Signature` header in these tests) no generator sends or checks itself: clients use
   * their customAuth hook, the Express server a custom verifier, the Ktor server an installed provider.
   */
  #suppress "@abhigyakrishna/tspgen-core/unsupported-auth-scheme" "sent and checked through the generated hooks"
  model SignatureAuth {
    type: Http.AuthType.http;
    scheme: "Signature";
  }

  @route("/secure")
  interface Secure {
    /** Service-level @useAuth: a valid bearer token is required. */
    @get @route("/secret") secret(): Greeting;

    /** Public despite the service-level @useAuth. */
    @get
    @route("/public")
    @useAuth(NoAuth)
    open(): Greeting;

    /** Anonymous or authenticated; a token that is sent must be valid. */
    @get
    @route("/optional")
    @useAuth(BearerAuth | NoAuth)
    optional(): Greeting;

    /** Either scheme is enough. */
    @get
    @route("/either")
    @useAuth(BearerAuth | PartnerKey)
    either(): Greeting;

    /** Both schemes are required (Ktor AuthenticationStrategy.Required). */
    @get
    @route("/both")
    @useAuth([BearerAuth, PartnerKey])
    both(): Greeting;
  }

  /** Interface-level @useAuth overrides the service's; an operation's own overrides the interface's. */
  @route("/partner")
  @useAuth(PartnerKey)
  interface Partner {
    @get list(): Greeting;
    @get
    @route("/bearer")
    @useAuth(BearerAuth)
    bearer(): Greeting;
  }

  /** A public interface with one authenticated operation inside. */
  @route("/lobby")
  @useAuth(NoAuth)
  interface Lobby {
    @get index(): Greeting;
    @get
    @route("/members")
    @useAuth(BearerAuth)
    members(): Greeting;
  }

  /** One path, a different requirement per method. */
  @route("/items")
  interface Items {
    @get @useAuth(NoAuth) list(): Greeting;
    @post create(): Greeting;
    @delete @useAuth([BearerAuth, PartnerKey]) purge(): Greeting;
  }

  /** A custom scheme, alone or as an alternative. */
  @route("/signed")
  interface Signed {
    /** The custom scheme or a bearer token. */
    @get @useAuth(SignatureAuth | BearerAuth) either(): Greeting;

    /** Only the custom scheme. */
    @get
    @route("/only")
    @useAuth(SignatureAuth)
    only(): Greeting;
  }

  @TypeSpec.Events.events
  union Ticks {
    tick: int32,
  }

  /** Server-sent event streams behind the service-level BearerAuth: the text writer and the SSE plugin. */
  @route("/stream")
  interface Stream {
    @get @route("/ticks") ticks(): TypeSpec.SSE.SSEStream<Ticks>;
    @get @route("/ticks-plugin") ticksPlugin(): TypeSpec.SSE.SSEStream<Ticks>;
  }
}

@@meta(
  SecureStore.Stream.ticksPlugin,
  "kotlin:ktor-server",
  #{ sse: "plugin" }
);
