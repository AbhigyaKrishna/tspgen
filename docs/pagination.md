# Pagination

TypeSpec 1.x paging operations (`@list`) get helpers that walk every page for you, in every generated
client (Kotlin Ktor, Next.js, Go and Python httpx). Servers need nothing new: a `@list`
operation is served like any other operation.

```tsp
model Pet { id: int32; name: string }
model PetPage {
  @pageItems items: Pet[];
  @continuationToken nextToken?: string;
  links?: { @nextLink next?: url };
}

@list @get op listPets(@query @continuationToken token?: string, @query @pageSize limit?: int32): PetPage;
```

## How pages are followed

The core IR describes each `@list` operation in `OperationIR.paging` (items path, next/prev/first/last links,
continuation token on both sides, `@offset` / `@pageIndex` / `@pageSize` parameters). Clients pick one strategy, in
this order:

| Declared | Next page |
| --- | --- |
| `@nextLink` in the response body or a response header | a `GET` of the link, resolved against the base URL (as a directory: `https://api/v1` + `pets?p=2` → `https://api/v1/pets?p=2`), with the call's header/cookie parameters and credentials |
| `@continuationToken` in the response body or a response header, and a request parameter (query, header, path or a top-level JSON body property) | the same call with the token, until a page has none (absent, null or empty) |
| `@offset` parameter | the same call with the offset advanced by the page's item count |
| `@pageIndex` parameter | the same call with the index advanced by one |

Offset and page-index paging stop at an empty page, or at a page shorter than `@pageSize` when the call passed one.
A next link or continuation token seen twice stops with an error instead of looping forever.

## Kotlin (Ktor client)

```kotlin
api.pets.listPetsPages(limit = 50).collect { page -> println(page.items.size) } // Flow<PetPage>
api.pets.listPetsItems().toList()                                             // Flow<Pet>
```

`<op>Pages` and `<op>Items` take the operation's own parameters and return cold `Flow`s; a repeated link or token
throws `IllegalStateException`. Toggle with the target's `features.paging` (default on).

## TypeScript (Next.js client)

```ts
for await (const pet of client.pets.listPetsItems({ limit: 50 })) console.log(pet.name); // grouped
for await (const page of client.listPetsPages({ limit: 50 })) console.log(page.items);  // flat
```

- `<op>Pages` / `<op>Items` are async generators with the method's own arguments (and `RequestOptions`).
- Next-link operations also get `<op>FromLink(link, …)`, fetching the page a link points to.
- With `features.effect`, the Effect client exposes both as `Stream`s.
- With `features.react-query` and hooks, `useInfinite<Group><Op>` (grouped) / `useInfinite<Op>` (flat) wrap
  `useInfiniteQuery`: `fetchNextPage()` loads the next page; page params are the token, link, offset or index.

Toggle with the target's `features.paging` (default on).

## Go (net/http client)

`<Op>Pages(ctx, request)` and `<Op>Items(ctx, request)` return iterators (`func(yield func(T, error) bool)`, usable with
`for … range` from Go 1.23); a failure is yielded last. Next links are fetched with `<Op>FromLink(ctx, link, request)`,
which resolves relative links against `BaseURL` and resends the request's headers and credentials. Go helpers are always
generated (there is no `features.paging` gate).

## Previous, first and last pages

With the client target's `features.page-links` (default off), operations whose response has `@prevLink`, `@firstLink` or
`@lastLink` get a method for each declared link: `<op>PrevPage`, `<op>FirstPage` and `<op>LastPage` (Python:
`<operation>_prev_page`, `_first_page` and `_last_page`). In TypeScript the operation must also use `@nextLink`.

## Limitations

- An operation with several success responses is not paged: tspgen reports `unsupported-paging` and generates the plain method only.
- Offsets and page indexes must be `int32`/`int64` parameters (Kotlin `Int`/`Long`, TypeScript `number`).
- Request continuation tokens nested deeper than a top-level body property are reported as `unsupported-paging`.
- Helper names avoid clashes with the group's methods by appending a number (`listPages2`).
- Go offsets and page indexes must be numeric parameters, and continuation tokens string parameters.
