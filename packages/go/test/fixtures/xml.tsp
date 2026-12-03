using Xml;
@service namespace Lib;

@nsDeclarations enum Ns { b: "http://example.com/books", x: "http://example.com/extra" }

@Xml.name("Tag") scalar tag extends string;
enum Status { open, closed }
model Author { name: string; @attribute born?: plainDate; }
@Xml.name("Book") @ns(Ns.b)
model Book {
  @attribute id: int32;
  @Xml.name("Title") title: string;
  @ns(Ns.x) note?: string;
  @unwrapped @Xml.name("Author") authors: Author[];
  tags: tag[];
  empty: string[];
  status: Status;
  cover: bytes;
  published: utcDateTime;
  @encode("rfc7231") seen: utcDateTime;
  rating: float64;
  counts: Record<int32>;
  lead?: Author;
  retired: boolean | null;
}
model Text { @attribute lang: string; @unwrapped value: string; }
model Page { @pageItems items: Author[]; @continuationToken next?: string; }
@error model Problem { @statusCode _: 400; @header contentType: "application/xml"; message: string; }

@route("/books") interface Books {
  @put save(@header contentType: "application/xml", @body book: Book): { @header contentType: "application/xml"; @body book: Book } | Problem;
  @route("/text") @put text(@header contentType: "text/xml", @body text: Text): { @header contentType: "text/xml"; @body text: Text };
  @route("/raw") @put raw(@header contentType: "application/xml", @body raw: string): { @header contentType: "application/xml"; @body raw: string };
  @route("/both") @put both(@header contentType: "application/xml" | "application/json", @body author: Author): void;
  @list @route("/pages") @get pages(@continuationToken @query token?: string): { @header contentType: "application/xml"; @body page: Page };
}
