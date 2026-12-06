import type { EmitContext } from "@typespec/compiler";
import { emitLanguage } from "@tspgen/core";
import { rustLanguage } from "./language.js";
import type { RustEmitterOptions } from "./lib.js";
import { rustModelsTarget } from "./models-target.js";

export async function $onEmit(context: EmitContext<RustEmitterOptions>): Promise<void> {
  await emitLanguage(context, rustLanguage, [rustModelsTarget]);
}
