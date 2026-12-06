import "@typespec/http";

using Http;

@service(#{ title: "Rust Compatibility Matrix Parity" })
@server("https://{host}:{port}", "Service endpoint", {
  host: string = "localhost",
  port: string = "8080",
})
namespace Matrix;

@encode(string)
scalar ExtId extends int64;

model XmlItem {
  sku: string;
  qty: int32;
}

model XmlOrder {
  id: string;
  items: XmlItem[];
}

model Item {
  id: string;
  name: string;
  note?: string | null;
}

model ItemPatch {
  name?: string;
  note?: string | null;
}

model OrderResult {
  requestId: string;
  firstSent: string;
}

model NavLinks {
  @nextLink next?: string;
  @prevLink prev?: string;
  @firstLink first?: string;
  @lastLink last?: string;
}

model NavPage {
  @pageItems items: Item[];
  links?: NavLinks;
}

@discriminator("category")
model Vehicle {
  category: string;
  wheels: int32;
}

@discriminator("fuel")
model MotorVehicle extends Vehicle {
  category: "motor";
  fuel: string;
}

model ElectricCar extends MotorVehicle {
  fuel: "electric";
  rangeKm: int32;
}

model GasCar extends MotorVehicle {
  fuel: "gas";
  mpg: float64;
}

model Bicycle extends Vehicle {
  category: "bicycle";
  gears: int32;
}

model NestedEncodings {
  blobs: bytes[];
  blobMap: Record<bytes>;
  ids: ExtId[];
  idMap: Record<ExtId>;
}

model OverlapA {
  id: string;
  extra?: int32;
}

model OverlapB {
  id: string;
  label?: string;
}

union AmbiguousUnion {
  a: OverlapA,
  b: OverlapB,
}

union CleanUnion {
  text: string,
  count: int32,
}

@route("/items")
interface Items {
  @sharedRoute
  @post
  createJson(
    @header contentType: "application/json",
    @body item: Item,
  ): {
    @header contentType: "application/json";
    @body item: Item;
  };

  @sharedRoute
  @post
  createText(
    @header contentType: "text/plain",
    @body text: string,
  ): {
    @header contentType: "text/plain";
    @body text: string;
  };

  @head
  @route("/{id}")
  exists(@path id: string): {
    @statusCode status: 204;
  } | {
    @statusCode status: 404;
  };

  @get
  @route("/{id}")
  getItem(
    @path id: string,
    @header("If-Match") ifMatch?: string,
    @header("If-None-Match") ifNoneMatch?: string,
  ): Item;

  @patch(#{ implicitOptionality: false })
  @route("/{id}")
  patchItem(
    @path id: string,
    @header contentType: "application/merge-patch+json",
    @body patch: ItemPatch,
  ): Item;

  @list
  @get
  @route("/nav")
  listNav(@query page?: int32): NavPage;
}

@route("/orders")
interface Orders {
  @post
  createOrder(
    @header("Repeatability-Request-ID") repeatabilityRequestId?: string,
    @header("Repeatability-First-Sent") repeatabilityFirstSent?: string,
    @body item: Item,
  ): OrderResult;

  @post
  @route("/xml")
  echoXml(
    @header contentType: "application/xml",
    @body order: XmlOrder,
  ): {
    @header contentType: "application/xml";
    @body order: XmlOrder;
  };
}

@route("/models")
interface Models {
  @post @route("/vehicle") echoVehicle(@body v: Vehicle): Vehicle;
  @post @route("/encoded") echoEncoded(@body body: NestedEncodings): NestedEncodings;
  @post @route("/union") echoUnion(@body body: CleanUnion): CleanUnion;
}
