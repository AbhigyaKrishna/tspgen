import {
  reportUnsupportedFeature,
  type ApiVersionConstant,
  type FileSpec,
  type Target,
} from "@abhigyakrishna/tspgen-core";
import { tsHelpers } from "./helpers.js";
import { relativeSpecifier, renderImports, type TsImport } from "./imports.js";
import { packageFiles } from "./package-files.js";
import type { TsDecl, TsIR } from "./transform/model.js";
import { codecsHelperImports } from "./transform/type-map.js";

const Z: TsImport = { name: "z", from: "zod", typeOnly: false, external: true };

/** File of the API version constants without a models barrel (`features.barrel: false`). */
export const API_VERSION_FILE = "models/api-version";

function declImports(decl: TsDecl, zod: boolean, effect = false): TsImport[] {
  const uses =
    decl.kind === "interface" ? decl.properties.map((p) => p.type) : decl.kind === "alias" ? [decl.type] : [];
  if (decl.kind === "interface" && decl.additional) uses.push(decl.additional);
  const extendsImports = decl.kind === "interface" ? decl.extends.flatMap((e) => e.imports) : [];
  const exact = decl.kind === "interface" && tsHelpers.exactArgs(decl) !== undefined;
  return [
    ...uses.flatMap((u) => u.imports),
    ...extendsImports,
    ...(zod
      ? [Z, ...uses.flatMap((u) => u.schemaImports), ...(exact ? codecsHelperImports(uses, "exactKeys") : [])]
      : []),
    ...(effect
      ? [
          { name: "Schema", from: "effect", typeOnly: false, external: true },
          ...uses.flatMap((u) => u.effectImports ?? []),
          ...(exact ? codecsHelperImports(uses, "exactKeysEffect") : []),
        ]
      : []),
    ...(effect && decl.kind === "interface" && decl.properties.some((p) => p.defaultValue)
      ? [{ name: "Effect", from: "effect", typeOnly: false, external: true }]
      : []),
  ];
}

const EFFECT_SCHEMA: TsImport = { name: "Schema", from: "effect", typeOnly: false, external: true };
const EFFECT_TRANSFORMATION: TsImport = {
  name: "SchemaTransformation",
  from: "effect",
  typeOnly: false,
  external: true,
};

/** Imports of the codecs file: zod for the date/big-number codecs, Effect for the big-number Effect schemas. */
function codecsImports(ir: TsIR): TsImport[] {
  const big = ir.exactJson === true;
  return [...(ir.zod ? [Z] : []), ...(big && ir.effect ? [EFFECT_SCHEMA, EFFECT_TRANSFORMATION] : [])];
}

function barrel(file: string, members: string[], ext: string, constants: ApiVersionConstant[] = []): FileSpec {
  return {
    path: `${file}.ts`,
    template: "ts/file",
    data: {
      imports: [],
      body: "ts/barrel",
      exports: members.map((m) => relativeSpecifier(file, m, ext)).toSorted(),
      constants,
    },
  };
}

/** Declarations grouped by namespace, in first-appearance order. */
function sections(decls: TsDecl[]): { title: string; decls: TsDecl[] }[] {
  const byNamespace = new Map<string, TsDecl[]>();
  for (const decl of decls) {
    const key = decl.namespace.join(".");
    let members = byNamespace.get(key);
    if (!members) {
      members = [];
      byNamespace.set(key, members);
    }
    members.push(decl);
  }
  return [...byNamespace].map(([title, members]) => ({ title, decls: members }));
}

/**
 * Built-in target: models/ (one file per declaration + barrel) or types.ts (single-file layout), and api/
 * (errors, results, barrel).
 */
export const tsModelsTarget: Target<TsIR> = {
  name: "typescript-models",
  kind: "models",
  language: "typescript",
  files: (ir, ctx) => {
    const ext = ir.importExtension;
    const files: FileSpec[] = ctx.features.values["package-files"] ? packageFiles(ir, ctx) : [];
    if (ir.layout === "single-file") {
      reportUnsupportedFeature(ctx.program, ctx.features, "barrel", 'layout "single-file"');
      if (ir.declarations.length > 0 || ir.apiVersions.length > 0) {
        files.push({
          path: "types.ts",
          template: "ts/file",
          data: {
            imports: renderImports(
              "types",
              [
                ...ir.declarations.flatMap((d) => declImports(d, ir.zod, ir.effect)),
                ...(ir.codecsFile === "types" ? codecsImports(ir) : []),
              ],
              ext,
            ),
            body: "ts/types",
            sections: sections(ir.declarations),
            constants: ir.apiVersions,
            zod: ir.zod,
            effect: ir.effect,
            codecs: ir.codecsFile === "types" ? (ir.codecs ?? ["dateTimeCodec"]) : undefined,
          },
        });
      }
    } else {
      for (const decl of ir.declarations) {
        files.push({
          path: `${decl.file}.ts`,
          template: "ts/file",
          data: {
            imports: renderImports(decl.file, declImports(decl, ir.zod, ir.effect), ext),
            body: `ts/model/${decl.kind}`,
            decl,
            zod: ir.zod,
            effect: ir.effect,
          },
        });
      }
      if (ir.codecsFile === "models/codecs") {
        files.push({
          path: "models/codecs.ts",
          template: "ts/file",
          data: {
            imports: renderImports("models/codecs", codecsImports(ir), ext),
            body: "ts/codecs",
            codecs: ir.codecs,
            zod: ir.zod,
            effect: ir.effect,
          },
        });
      }
      if (!ir.barrel) {
        if (ir.apiVersions.length > 0) {
          files.push({
            path: `${API_VERSION_FILE}.ts`,
            template: "ts/file",
            data: { imports: [], body: "ts/api-version", constants: ir.apiVersions },
          });
        }
      } else if (ir.declarations.length > 0 || ir.apiVersions.length > 0) {
        files.push(
          barrel(
            "models/index",
            ir.declarations.map((d) => d.file),
            ext,
            ir.apiVersions,
          ),
        );
      }
    }
    if (ir.xml)
      files.push({
        path: `${ir.xml.file}.ts`,
        template: "ts/file",
        data: { imports: [], body: "ts/xml-codec", xml: ir.xml },
      });
    if (!ir.apiActive) return files;
    files.push({
      path: "api/errors.ts",
      template: "ts/file",
      data: {
        imports: renderImports(
          "api/errors",
          ir.errorClasses.flatMap((e) => e.body.imports),
          ext,
        ),
        body: "ts/api/errors",
        errors: ir.errorClasses,
      },
    });
    const apiFiles = ["api/errors"];
    if (ir.results.length > 0) {
      const imports = ir.results.flatMap((r) =>
        r.variants.flatMap((v) => [...(v.body?.imports ?? []), ...v.headers.flatMap((h) => h.type.imports)]),
      );
      files.push({
        path: "api/results.ts",
        template: "ts/file",
        data: { imports: renderImports("api/results", imports, ext), body: "ts/api/results", results: ir.results },
      });
      apiFiles.push("api/results");
    }
    files.push(barrel("api/index", apiFiles, ext));
    return files;
  },
};
