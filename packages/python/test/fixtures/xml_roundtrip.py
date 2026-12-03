"""Round trip of fixtures/xml.tsp through the generated client and server."""

from __future__ import annotations

import datetime
import decimal
import sys
import xml.etree.ElementTree as ET

from harness import sync_client

from app.client import ApiError, Client
from app.models import Book, Circle, Fault, PageTag, Square, Tag, Text
from app.models import _xml
from app.models import operations as ops

UTC = datetime.timezone.utc
WHEN = datetime.datetime(2022, 8, 26, 14, 38, tzinfo=UTC)
BOOK = Book(
    id=7, title="a < b & \"c\"", price=decimal.Decimal("12345678901234567890.10"), seen=WHEN, at=WHEN, data=b"hi", open=True,
    tags=[Tag(label="x"), Tag(label="")], authors=["A", "B"], codes=[], meta={"Color": "blue"}, note=None,
)
BOOK.parent = BOOK.model_copy()
requests: list[bytes] = []


class Books:
    def create(self, ctx, book):
        requests.append(ctx.request.body if hasattr(ctx.request, "body") and isinstance(ctx.request.body, bytes) else b"")
        return book

    def fail(self, ctx):
        raise ApiError(400, Fault(code=3, message="no"))

    def text(self, ctx, text):
        return text

    def shape(self, ctx, shape):
        return shape

    def tags(self, ctx, marker=None):
        return PageTag(items=[Tag(label=marker or "1")], next=None if marker else "2")


http = sync_client(sys.argv[1], "app.server", {"books": Books()})
client = Client("http://test", http_client=http)
got = client.books.create(BOOK)
assert got == BOOK, (got, BOOK)

content, content_type, _ = ops.BOOKS_CREATE.body.encode(BOOK)
assert content_type == "application/xml"
root = ET.fromstring(content)
NS = "{http://example.com/schema}"
assert b'<smp:XmlBook xmlns:smp="http://example.com/schema" book-id="7">' in content, content
assert root.tag == NS + "XmlBook" and "lang" not in root.attrib
assert root.find(NS + "title").text == 'a < b & "c"'
assert root.find("price").text == "12345678901234567890.10"
assert root.find("seen").text == "Fri, 26 Aug 2022 14:38:00 GMT" and root.find("at").text == "2022-08-26T14:38:00Z"
assert root.find("data").text == "aGk=" and root.find("open").text == "true" and root.find("Pages") is None
assert [a.text for a in root.findall("Author")] == ["A", "B"]
assert [t.find("label").text for t in root.find("tags").findall("Tag")] == ["x", None]
assert len(root.find("Codes")) == 0 and root.find("meta/Color").text == "blue" and root.find("note") is None

try:
    client.books.fail()
    raise AssertionError("expected 400")
except ApiError as error:
    assert error.status == 400 and error.body == Fault(code=3, message="no"), error.body
text = Text(lang="en", content="  spaced\ttext\n")
assert client.books.text(text) == text
for shape in (Circle(radius=1.5), Square(side=2)):
    got = client.books.shape(shape)
    assert got == shape and type(got) is type(shape), got
assert b'kind="circle"' in ops.BOOKS_SHAPE.body.encode(Circle(radius=1.5))[0]
assert [t.label for t in client.books.tags_items()] == ["1", "2"]

seen = http.get("http://test/books/tags")
assert seen.headers["content-type"].startswith("application/xml")


def post(body: bytes) -> int:
    return http.post("http://test/books", content=body, headers={"content-type": "application/xml"}).status_code


assert post(content) == 200
lol = b'<!DOCTYPE l [<!ENTITY a "x"><!ENTITY b "&a;&a;">]><XmlBook>&b;</XmlBook>'
for hostile in (
    lol, b'<!DOCTYPE l SYSTEM "file:///etc/passwd"><XmlBook/>', b"<!DOCTYPE l><XmlBook/>", b"not xml", b"<a><b></a>", b"{}",
    b"<Other/>", b"<a>" * 500 + b"</a>" * 500, b"<?xml version='1.0' encoding='nope'?><a/>",
):
    assert post(hostile) == 400, hostile
for hostile in (lol, b"<!DOCTYPE l><XmlBook/>"):
    try:
        _xml.decode(ops.BOOKS_CREATE.body.xml, hostile)
        raise AssertionError("accepted a DTD")
    except ValueError as error:
        assert "DTD" in str(error)
for bad in (BOOK.model_copy(update={"title": "\x00"}), BOOK.model_copy(update={"meta": {"a b": "c"}})):
    try:
        ops.BOOKS_CREATE.body.encode(bad)
        raise AssertionError("encoded an inexpressible value")
    except ValueError:
        pass
print("PASS")
