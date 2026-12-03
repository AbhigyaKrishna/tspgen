@service namespace S;
@Xml.nsDeclarations enum Ns { smp: "http://example.com/schema" }
model Tag { label: string; }
@Xml.name("XmlBook")
@Xml.ns(Ns.smp)
model Book {
  @Xml.attribute @Xml.name("book-id") id: int32;
  @Xml.attribute lang?: string;
  @Xml.ns(Ns.smp) title: string;
  @encodedName("application/xml", "Pages") pages?: int32;
  price: decimal;
  @encode(DateTimeKnownEncoding.rfc7231) seen: utcDateTime;
  at: utcDateTime;
  data?: bytes;
  open: boolean;
  tags: Tag[];
  @Xml.unwrapped @Xml.name("Author") authors: string[];
  @Xml.name("Codes") codes?: int32[];
  meta?: Record<string>;
  parent?: Book;
  note: string | null;
}
model Text { @Xml.attribute lang: string; @Xml.unwrapped content: string; }
@discriminator("kind") model Shape { @Xml.attribute kind: string; }
model Circle extends Shape { kind: "circle"; radius: float64; }
model Square extends Shape { kind: "square"; side: int32; }
model Page<T> { @pageItems @Xml.name("Items") items: T[]; @continuationToken @Xml.name("Next") next?: string; }
model Fault { code: int32; message: string; }
@error model Failed { @statusCode _: 400; @header contentType: "application/xml"; @body body: Fault; }
alias Xml1<T> = { @header contentType: "application/xml"; @body body: T; };
@route("/books") interface Books {
  @post create(@header contentType: "application/xml", @body book: Book): Xml1<Book> | Failed;
  @get @route("/fail") fail(): Xml1<Book> | Failed;
  @post @route("/text") text(@header contentType: "text/xml", @body text: Text): Xml1<Text>;
  @post @route("/shape") shape(@header contentType: "application/xml", @body shape: Shape): Xml1<Shape>;
  @list @get @route("/tags") tags(@query @continuationToken marker?: string): Xml1<Page<Tag>>;
}
