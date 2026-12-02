import { emitLanguage } from "@abhigyakrishna/tspgen-core";
import type { EmitContext } from "@typespec/compiler";
import type { PythonEmitterOptions } from "./lib.js";
import { pythonLanguage } from "./language.js";
import { pythonModelsTarget } from "./models-target.js";

export async function $onEmit(context: EmitContext<PythonEmitterOptions>): Promise<void> {
  await emitLanguage(context, pythonLanguage, [pythonModelsTarget]);
}
