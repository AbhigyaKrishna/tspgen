[← Documentation](README.md) · [Options](options.md) · [Compatibility](compatibility.md)

# Pagination (`@list`)

TypeSpec 1.x paging operations (`@list`) automatically generate page and item iterators in **every generated client** (Kotlin Ktor, TypeScript Next.js, Go `net/http`, Python `httpx`, Java `HttpClient` / OkHttp, and Rust `reqwest` / `ureq`). Servers need nothing special—a `@list` operation is served like any other endpoint.

```tsp
model Pet { id: int32; name: string; }

model PetPage {
  @pageItems items: Pet[];
  @continuationToken nextToken?: string;
  links?: { @nextLink next?: url };
}

@list @get op listPets(
  @query @continuationToken token?: string,
  @query @pageSize limit?: int32,
): PetPage;
```

## How Pages Are Followed

Clients automatically pick the first declared strategy in priority order and guard against duplicate tokens/links:

```mermaid
flowchart LR
  OP["@list Operation"] --> NL{"@nextLink?"}
  NL -- Yes --> GET["GET resolved link (same-origin creds)"]
  NL -- No --> CT{"@continuationToken?"}
  CT -- Yes --> TOK["Repeat call with next token"]
  CT -- No --> OFF{"@offset?"}
  OFF -- Yes --> ADV["Advance offset by item count"]
  OFF -- No --> IDX["Increment @pageIndex by 1"]

  GET & TOK & ADV & IDX --> STOP{"Stop condition?"}
  STOP -- "Empty or short page" --> DONE["Stop cleanly"]
  STOP -- "Repeated link or token" --> ERR["Throw loop error"]
  STOP -- "More pages" --> OP
```

| Declared in TypeSpec | Next-Page Behavior |
|---|---|
| `@nextLink` in the response body or response header | Sends a `GET` to the resolved link (relative to `baseUrl` as a directory: `https://api/v1` + `pets?p=2` → `https://api/v1/pets?p=2`) with the call's headers/cookies and credentials *(credentials are stripped on cross-origin links)* |
| `@continuationToken` in response body/header + request parameter (query, header, path, or top-level JSON body property) | Repeats the call with the new token until absent, `null`, or empty |
| `@offset` parameter | Repeats the call advancing the offset by the page's item count |
| `@pageIndex` parameter | Repeats the call incrementing the page index by `1` |

> [!NOTE]
> Offset and page-index paging stop on an empty page—or on a page shorter than `@pageSize` when supplied. Seeing the same next link or continuation token twice immediately stops with an error to prevent infinite loops.

## Kotlin (Ktor Client)

```kotlin
api.pets.listPetsPages(limit = 50).collect { page -> println(page.items.size) } // Flow<PetPage>
val all: List<Pet> = api.pets.listPetsItems().toList()                          // Flow<Pet>
```

- `<op>Pages` and `<op>Items` accept the operation's parameters and return cold `Flow`s; a repeated link or token throws `IllegalStateException`.
- Controlled by `features.paging` on the target (default `true`).

## TypeScript (Next.js Client)

```ts
for await (const pet of client.pets.listPetsItems({ limit: 50 })) console.log(pet.name); // grouped
for await (const page of client.listPetsPages({ limit: 50 })) console.log(page.items);  // flat
```

- `<op>Pages` / `<op>Items` are async generators accepting the method's arguments (plus `RequestOptions`).
- `@nextLink` operations also generate `<op>FromLink(link, …)` to fetch any arbitrary page link directly.
- With `features.effect`, the Effect client exposes both helpers as Effect `Stream`s.
- With `features.react-query` and hooks enabled, `useInfinite<Group><Op>` (grouped) / `useInfinite<Op>` (flat) wrap TanStack Query's `useInfiniteQuery` with `fetchNextPage()`.
- Controlled by `features.paging` on the target (default `true`).

## Go (`net/http` Client)

```go
for item, err := range api.PetsListPetsItems(ctx, client.PetsListPetsRequest{Limit: ptr(int32(50))}) {
    if err != nil { return err }
    fmt.Println(item.Name)
}
```

- `<Op>Pages(ctx, request)` and `<Op>Items(ctx, request)` return Go 1.23+ range iterators (`func(yield func(T, error) bool)`); any error is yielded last.
- Next-link operations also generate `<Op>FromLink(ctx, link, request)`, resolving relative links against `BaseURL` and re-sending headers and credentials (for same-origin links).
- Always generated when `@list` operations are present (no `features.paging` gate).

## Python (`httpx` Client)

```python
for pet in client.pets.list_pets_items(limit=50):       # sync Client
    print(pet.name)

async for page in async_client.pets.list_pets_pages():  # AsyncClient
    print(len(page.items))
```

- `<op>_pages` and `<op>_items` work on both sync `Client` and `AsyncClient`.
- Links and continuation tokens work in both response bodies and headers (with header values, each yielded page is a `Reply`).
- A repeated link or token raises `RuntimeError`.

## Java (JDK `HttpClient` & OkHttp Clients)

```java
for (PetPage page : client.pets().listPetsPages(50)) {
    System.out.println(page.getItems().size());
}
for (Pet pet : client.pets().listPetsItems(50)) {
    System.out.println(pet.getName());
}
```

- `<op>Pages`, `<op>Items`, and `<op>FromLink` (for `@nextLink` operations) return standard `Iterable`s that lazily fetch pages on demand.
- Works identically on both `java-httpclient` and `java-okhttp-client`.

## Rust (`reqwest` & `ureq` Clients)

```rust
let pages = client.pets().list_pets_pages(Some(50)).await?;  // Vec<PetPage> (async reqwest)
let all = client.pets().list_pets_items(Some(50)).await?;    // Vec<Pet>
```

- `<op>_pages`, `<op>_items`, and `<op>_from_link` (for `@nextLink` operations) work on both async `rust-reqwest-client` and blocking `rust-ureq-client` (without `.await`).

## Previous, First, and Last Page Links

Enable `features.page-links: true` (default `false`) on a client target to generate navigation helpers for declared `@prevLink`, `@firstLink`, and `@lastLink` fields:

- **Kotlin / TypeScript / Go / Java:** `<op>PrevPage`, `<op>FirstPage`, `<op>LastPage` (Go: `<Op>PrevPage`, …).
- **Python / Rust:** `<op>_prev_page`, `<op>_first_page`, `<op>_last_page`.

*(In TypeScript, the operation must also declare `@nextLink`.)*

## Limitations

- Operations with multiple success responses are not paged: tspgen warns `unsupported-paging` and emits the plain method only.
- Offsets and page indexes must be `int32`/`int64` (Go: numeric parameters; continuation tokens must be strings).
- Request continuation tokens nested deeper than a top-level JSON body property warn `unsupported-paging`.
- Helper names avoid colliding with existing group methods by appending a numeric suffix (e.g. `listPages2`).
