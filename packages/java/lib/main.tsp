import "../dist/tsp-index.js";
import "@abhigyakrishna/tspgen-core";

using TypeSpec.Reflection;

namespace Java;

/** Override the generated Java identifier. */
extern dec name(target: unknown, value: valueof string);

/** Add an annotation (Java source, e.g. `@SuppressWarnings("unused")`) to the generated declaration. */
extern dec annotate(target: unknown, annotation: valueof string);

/** Map this type or property to a fully-qualified Java type, e.g. `java.util.UUID`. */
extern dec type(target: Model | ModelProperty | Scalar | Enum | Union, fqn: valueof string);

/** Place the generated declaration in the given Java package. */
extern dec packageName(target: Model | Enum | Union, value: valueof string);
