import type { EmitContext } from "@typespec/compiler";
import { emitLanguage } from "@abhigyakrishna/tspgen-core";
import { javaLanguage } from "./language.js";
import type { JavaEmitterOptions } from "./lib.js";
import { javaModelsTarget } from "./models-target.js";

export async function $onEmit(context: EmitContext<JavaEmitterOptions>): Promise<void> {
  await emitLanguage(context, javaLanguage, [javaModelsTarget]);
}
