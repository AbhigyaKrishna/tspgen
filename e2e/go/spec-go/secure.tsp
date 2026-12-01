import "@typespec/http";
import "@abhigyakrishna/tspgen-core";

using Http;
using TspGen;

// Go-only contract: authentication, uploads and WebSockets (the shared e2e/spec contracts are used by other languages).
@service(#{ title: "Secure Go" })
@useAuth(BearerAuth)
namespace SecureGo {
  model Greeting {
    message: string;
  }

  model PartnerKey is ApiKeyAuth<ApiKeyLocation.header, "X-Partner">;
  model QueryKey is ApiKeyAuth<ApiKeyLocation.query, "api_key">;

  @route("/secure")
  interface Secure {
    @get @route("/secret") secret(): Greeting;

    @get @route("/public") @useAuth(NoAuth) open(): Greeting;

    @get @route("/optional") @useAuth(BearerAuth | NoAuth) optional(): Greeting;

    @get @route("/either") @useAuth(BearerAuth | PartnerKey) either(): Greeting;

    @get @route("/both") @useAuth([BearerAuth, PartnerKey]) both(): Greeting;

    @get @route("/basic") @useAuth(BasicAuth) basic(): Greeting;

    @get @route("/query") @useAuth(QueryKey) queryKey(): Greeting;
  }

  model Message {
    text: string;
  }

  @TspGen.meta("go", #{ webSocket: true })
  @get
  @route("/rooms/{room}")
  @useAuth(BearerAuth)
  op connect(@path room: string): {
    @statusCode status: 101;
  };

  model Upload {
    caption: HttpPart<string>;
    meta: HttpPart<Message>;
    doc: HttpPart<File>;
    tags?: HttpPart<string>[];
  }

  model UploadReceipt {
    caption: string;
    metaText: string;
    filename?: string;
    contentType?: string;
    text: string;
    tags: string[];
  }

  model FileReceipt {
    filename?: string;
    contentType?: string;
    text: string;
  }

  model Bundle {
    title: HttpPart<string>;
    note: HttpPart<Message>;
    file: HttpPart<File>;
  }

  @route("/uploads")
  interface Uploads {
    @post @route("/form") form(
      @header contentType: "multipart/form-data",
      @multipartBody body: Upload,
    ): UploadReceipt;

    @put @route("/file") putFile(@bodyRoot file: File): FileReceipt;

    @get @route("/file") getFile(): File;

    @get @route("/bundle") bundle(): {
      @header contentType: "multipart/form-data";
      @multipartBody body: Bundle;
    };
  }
}
