import type { DecoratorContext, Type } from "@typespec/compiler";

export { $lib } from "./lib.js";

function noop(_context: DecoratorContext, _target: Type, _value: string): void {}

export const $decorators = {
  Java: { name: noop, annotate: noop, type: noop, packageName: noop },
};
