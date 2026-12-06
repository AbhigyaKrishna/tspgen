import "../dist/tsp-index.js";
import "@tspgen/core";

using TypeSpec.Reflection;

namespace Rust;

/** Override the generated Rust identifier. */
extern dec name(target: unknown, value: valueof string);

/** Add a `#[derive(...)]` trait (e.g. `Hash` or `Copy`) to the generated declaration. */
extern dec derive(target: Model | Enum | Union, traitName: valueof string);

/** Add an attribute (Rust source, e.g. `#[allow(dead_code)]`) to the generated declaration. */
extern dec attr(target: unknown, attribute: valueof string);

/** Map this type or property to a Rust type path, e.g. `uuid::Uuid`. */
extern dec type(target: Model | ModelProperty | Scalar | Enum | Union, path: valueof string);

/** Place the generated declaration in the given Rust submodule. */
extern dec moduleName(target: Model | Enum | Union, value: valueof string);
