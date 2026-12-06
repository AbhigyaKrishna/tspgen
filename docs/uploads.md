[← Documentation](README.md) · [Options](options.md) · [Compatibility](compatibility.md)

# Uploads (Multipart & File Bodies)

Declare structured multipart forms with `@multipartBody` and `HttpPart<T>`, or single binary uploads/downloads with `Http.File`:

```tsp
model PhotoUpload {
  caption: HttpPart<string>;
  rating?: HttpPart<int32>;
  pet: HttpPart<Pet>;             // JSON part
  photo: HttpPart<File>;          // File part
  extras?: HttpPart<File>[];      // Repeated file part
}

@route("/uploads")
interface Uploads {
  @post upload(@header contentType: "multipart/form-data", @multipartBody body: PhotoUpload): UploadReceipt;
  @put @route("/avatar") avatar(@bodyRoot file: File<"image/png">): void;
}
```

## Part Classification & Server Modes

```mermaid
flowchart LR
  subgraph Parts["@multipartBody Parts"]
    T["Scalars / Enums / Literals -> Text part"]
    J["Models / Arrays / Unions -> JSON part"]
    F["Http.File / bytes -> Binary file part"]
  end

  Parts --> M{"Ktor Server Mode"}
  M --> B["buffered (default): PhotoUpload (capped)"]
  M --> S["streaming: Flow of PhotoUploadPart"]
  M --> R["raw: Ktor MultiPartData"]
```

- **Custom envelopes:** `HttpPart<{ @header contentType: "application/vnd.x+json"; @body value: Meta }>` becomes a `Meta` part carrying that content type with no wrapper model.
- **Automatic `Content-Type`:** Declared `contentType` header parameters are omitted from generated signatures—the HTTP runtime sets the header and multipart boundary automatically. A plain `Http.File`'s `*/*` counts as no declared media type.

## Target Representation Overview

| Target | Multipart Body | Binary File Body (`Http.File`) |
|---|---|---|
| **Kotlin models** | Plain (non-`@Serializable`) data class `PhotoUpload`; file parts are `HttpFile(filename, contentType, bytes)` / `List<HttpFile>` | `HttpFile` (`HttpFile.kt` emitted only when used) |
| **Ktor server (`buffered`, default)** | `upload(body: PhotoUpload)` — declared parts buffered in memory; missing required part → `400` | `avatar(file: HttpFile)` (filename from `Content-Disposition`) |
| **Ktor server (`streaming`)** | `upload(parts: Flow<PhotoUploadPart>)` (`PhotoUploadPart.Caption`, `PhotoUploadPart.Photo(…, channel)`) | `avatar(contentType: String?, channel: ByteReadChannel)` |
| **Ktor server (`raw`)** | `upload(data: MultiPartData)` | `avatar(channel: ByteReadChannel)` |
| **Ktor client** | `upload(body: PhotoUpload)` → `MultiPartFormDataContent` | `avatar(file: HttpFile)` |
| **TypeScript models** | Plain object / interface; file parts are `globalThis.Blob` (Zod: `z.instanceof(globalThis.Blob)`) | `globalThis.Blob` |
| **Next.js client (grouped / flat)** | Sent as `FormData` (browser/Node `fetch` sets `Content-Type` + boundary) | `Blob` sent directly with `blob.type` or declared type |
| **Express 5 server** | Parsed into declared model/tuple shape; file parts arrive as `Blob` / `File` | `Blob` / `File` (buffered up to `max-body-size`) |
| **Go (`net/http` & Gin)** | Per-operation form struct (`<Op>Form` / `<Op>ResponseForm`) with `*File`, text, JSON, and slice fields | `*File` (`Filename`, `ContentType`, `Contents`) |
| **Python (`httpx`, FastAPI, Django)** | Generated multipart fields/form mapping with `File(content, filename, content_type)` parts | `File` (`bytes`, optional filename & content type) |
| **Java (`HttpClient`, OkHttp, Spring, JAX-RS)** | Generated form class (`<Op>Form`) with `ApiFile` parts, decoded text/JSON fields, and lists | `ApiFile(byte[] content, String filename, String contentType)` |
| **Rust (`reqwest`, `ureq`, Axum, Actix Web)** | Generated form struct (`<Op>Form`) with `runtime::ApiFile` parts, decoded text/JSON fields, and `Vec`s | `runtime::ApiFile { content: Vec<u8>, filename, content_type }` |

---

## Kotlin (Ktor Server & Client)

Choose the Ktor server mode with the `multipart` target option (`buffered` | `streaming` | `raw`), or override per operation/interface/namespace via `@meta`:

```tsp
@@meta(PetStore.Uploads.upload, "kotlin:ktor-server", #{ multipart: "streaming", maxUploadSize: 1048576 });
```

### Size Limits (`max-upload-size`)
Defaults to **50 MiB** (Ktor's `formFieldLimit`). Exceeding a limit responds with **413 Payload Too Large** (with RFC 9457 problem JSON when `error-body: problem`):
- Every multipart part in all modes is capped at `max-upload-size` via `receiveMultipart(formFieldLimit)`.
- `buffered` mode also caps the combined buffered size of all declared parts (and buffered file bodies).
- `streaming` and `raw` modes hand parts/channels to the service as they arrive without a total cap.
- Exceptions thrown by your service or streaming collector propagate unchanged.

### Ktor Server & Client Notes
- **Duplicate single parts:** Both `buffered` and `streaming` answer `400` if a non-list part (`HttpPart<T>`) is sent more than once.
- **Streaming `Flow` rules:** May be collected once (a second collection throws `IllegalStateException`); each file part's `channel` is readable only until the collector returns for that part. Missing required parts are checked once the flow finishes; undeclared parts are skipped.
- **Filenames required for file parts:** Ktor reads parts without a `filename` as UTF-8 text (which corrupts binary data), so `buffered` and `streaming` answer `400` if a file part lacks `filename="..."`. Generated clients always send one (falling back to the part name).
- **JSON parts** use the shared models JSON configuration (including `java.time` serializers) and preserve custom JSON content types.
- **Tuple & `multipart/mixed` support:** Tuple fields become `item1`, `item2`, …; explicit `HttpPart` names are kept, unnamed parts use positional names, and a trailing unnamed repeated part consumes remaining unnamed parts.
- **File & multipart responses:** File responses return `HttpFile` (preserving filename, media type, and bytes); multipart responses return the declared plain model or tuple model.

> [!NOTE]
> Ktor's multipart response reader uses [Ktor 3.6's `CIOMultipartDataBase`](https://github.com/ktorio/ktor/blob/3.6.0/ktor-http/ktor-http-cio/common/src/io/ktor/http/cio/CIOMultipartDataBase.kt) with `InternalAPI` opt-in for `multipart/mixed` support. Revalidate it when upgrading Ktor.

---

## TypeScript (Next.js & Express)

- **JSON parts in Next.js:** Serialized as a `Blob` with the part's declared JSON content type (`application/json` or custom `+json`). Note that `fetch` attaches `filename="blob"`, which frameworks like multer/FastAPI may treat as a file upload; `multipart/mixed` requests are sent as `multipart/form-data` (the only form `FormData` encodes).
- **Tuple multipart bodies:** Keyed `item1`, `item2`, … (wire names use declared names or `part1`, `part2`, …).
- **File & multipart responses:** File downloads resolve to `Blob` (or `File` when `Content-Disposition` carries a filename). Multipart responses decode into the declared model or tuple object (unnamed parts matched by position).
- **Raw binary bodies:** Non-JSON `bytes` requests accept `Uint8Array | ArrayBuffer | Blob` and responses resolve to `Uint8Array`.
- **Hooks & Server Actions:** React Query hooks and Server Actions skip upload and binary/multipart response operations—call the generated client directly.

---

## Go, Python, Java & Rust

- **Go:** Uses `*File` (`Filename`, `ContentType`, `Contents`) and per-operation `<Op>Form` / `<Op>ResponseForm` structs (tuple bodies use `Item1`, `Item2`, … with wire names `part1`, `part2`, …). Servers buffer bodies up to `max-body-size`.
- **Python:** Both `httpx` clients and FastAPI/Django servers support file bodies, downloads, and multipart forms (model and tuple shapes), respecting `max-body-size` on servers (`413` when exceeded).
- **Java:** Both `java-httpclient` and `java-okhttp-client`, plus Spring Web MVC and JAX-RS servers, use `ApiFile` and generated form classes (`<Op>Form`), enforcing `max-body-size` (`413`) on servers.
- **Rust:** Both `rust-reqwest-client` and `rust-ureq-client`, plus Axum and Actix Web servers, use `runtime::ApiFile` and generated form structs (`<Op>Form`), enforcing `max-body-size` (`413`) on servers.

---

## Diagnostics

| Diagnostic | Level | Cause & Fix |
|---|---|---|
| `unsupported-multipart-base` | Error | A multipart body model `extends` another model with parts (TypeSpec ignores inherited parts). Spread the base with `...Base` instead. |
| `ambiguous-multipart-parts` | Error | Repeated unnamed part before another unnamed part, or duplicate explicit part names. |
| `file-in-json` | Warning | `Http.File` used inside a JSON model (unsupported in all targets). |
| `multipart-model-in-json` | Warning | A model containing `HttpPart`s is also referenced as a JSON body or property. |
| `http-file-conflict` | Error (Kotlin) | A user model named `HttpFile` in the models package clashes with the generated class—rename with `@Kotlin.name`. |
