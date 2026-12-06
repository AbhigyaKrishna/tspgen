import type { EmitContext } from "@typespec/compiler";
import { emitLanguage } from "@tspgen/core";
import { pythonLanguage } from "./language.js";
import type { PythonEmitterOptions } from "./lib.js";
import { pythonModelsTarget } from "./models-target.js";

export async function $onEmit(context: EmitContext<PythonEmitterOptions>): Promise<void> {
  await emitLanguage(context, pythonLanguage, [pythonModelsTarget]);
}
