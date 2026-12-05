export { $lib, GO_EMITTER, goFeatures, reportDiagnostic, type GoEmitterOptions } from "./lib.js";
export { $onEmit } from "./emitter.js";
export { goLanguage } from "./language.js";
export { goModelsTarget } from "./models-target.js";
export { constraintsLiteral, nullShape } from "./validation.js";
export {
  fileName,
  goName,
  goOperations,
  goType,
  goTypeName,
  typeUse,
  localModuleVersion,
  transformToGo,
  validModule,
  validPackage,
  type GoIR,
  type GoDecl,
  type GoOperation,
  type GoType,
  type GoBody,
  type GoBodyKind,
  type GoResponse,
  type GoField,
} from "./transform.js";
export * from "./options.js";
export * from "./http.js";
export { planServerFiles, type GoServerTransport, type GoServerRoute } from "./server.js";
export { goSourceFile, type GoSourceSection } from "./source.js";
export {
  httpOperationPlan,
  referencesModels,
  statusCondition,
  defaultContentType,
  type GoHTTPOperation,
  type GoForm,
  type GoEventType,
  type GoRole,
} from "./http/operations.js";
export { httpModuleFile, readmeFile } from "./http/files.js";
export * from "./libraries.js";
