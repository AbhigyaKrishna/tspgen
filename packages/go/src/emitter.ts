import type { EmitContext } from "@typespec/compiler";
import { emitLanguage } from "@abhigyakrishna/tspgen-core";
import { goLanguage } from "./language.js";
import type { GoEmitterOptions } from "./lib.js";
import { goModelsTarget } from "./models-target.js";

export async function $onEmit(context: EmitContext<GoEmitterOptions>): Promise<void> {
  await emitLanguage(context, goLanguage, [goModelsTarget]);
}
