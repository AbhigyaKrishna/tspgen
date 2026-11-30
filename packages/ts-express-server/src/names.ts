import { camel, typeName, type TsGroup, type TsOperation, type TsService } from "@abhigyakrishna/tspgen-typescript";

export const names = {
  serviceFile: (s: TsService) => `server/${camel(s.name)}`,
  groupHandlers: (g: TsGroup) => `${g.name}Handlers`,
  groupProperty: (g: TsGroup) => camel(g.name),
  serviceHandlers: (s: TsService) => `${s.name}ApiHandlers`,
  router: (s: TsService) => `create${s.name}Router`,
  params: (g: TsGroup, op: TsOperation) => `${g.name}${typeName(op.name)}Params`,
  paramsSchema: (g: TsGroup, op: TsOperation) => `${g.name}${typeName(op.name)}ParamsSchema`,
  partsConst: (g: TsGroup, op: TsOperation) => `${camel(g.name)}${typeName(op.name)}Parts`,
  auth: (s: TsService) => `${s.name}Auth`,
  routerOptions: (s: TsService) => `${s.name}RouterOptions`,
  socketOptions: (s: TsService) => `${s.name}WebSocketOptions`,
  attach: (s: TsService) => `attach${s.name}WebSockets`,
};
