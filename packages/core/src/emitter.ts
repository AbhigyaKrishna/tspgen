import { NoTarget, resolvePath, type EmitContext } from "@typespec/compiler";
import { loadVersioning, serviceVersions } from "./ir/versioning.js";
import { reportDiagnostic } from "./lib.js";
import { checkMovedOptions } from "./moved-options.js";
import { coreMovedOptions, type CoreEmitterOptions } from "./options.js";
import { normalizeDir } from "./output/manifest.js";
import { runPipeline } from "./pipeline/run.js";
import { loadPlugins } from "./plugins/load.js";
import type { TspGenPlugin } from "./plugins/plugin.js";
import { loadTargets, type TargetSpec } from "./targets/load.js";
import type { LanguageModule, Target } from "./targets/target.js";

export interface LanguageEmitterOptions extends CoreEmitterOptions {
  targets?: TargetSpec[];
}

/** Standard `$onEmit` body: load plugins and targets from the project, then run the pipeline. */
export async function emitLanguage<L>(
  context: EmitContext<LanguageEmitterOptions>,
  language: LanguageModule<L>,
  builtinTargets: Target<L>[],
): Promise<void> {
  const { program, options } = context;
  const baseDir = program.projectRoot;
  const moved = { ...coreMovedOptions, ...language.movedOptions };
  // Checked before loading targets, but not returned on immediately: a target's own moved keys (checked by
  // `loadTargets`) must still be reported in this same run, so fixing the language-level one doesn't just reveal
  // a target-level one on the next run. Plugins are not loaded, and nothing is emitted, when either fails.
  const languageMovedOk = checkMovedOptions(program, options as unknown as Record<string, unknown>, moved);
  const targets = await loadTargets<L>(program, options.targets ?? [], baseDir, language.name);
  if (!languageMovedOk || !targets) return;
  const plugins = await loadPlugins(program, options.plugins ?? [], baseDir);
  if (!plugins) return;
  const templateDir = options["template-dir"];
  const dir = (spec: string | undefined) =>
    spec ? resolveOutputDir(spec, baseDir, context.emitterOutputDir) : undefined;
  const modelsDir = dir(options["models-output-dir"]);
  const run = (version?: string) => {
    const within = (path: string) => (version === undefined ? path : resolvePath(path, version));
    const targetDir = (path: string | undefined) => (path ? { outputDir: within(path) } : {});
    return runPipeline<L>({
      program,
      outputDir: within(context.emitterOutputDir),
      language,
      targets: [
        ...builtinTargets.map((target) => ({ target, options: {}, ...targetDir(modelsDir) })),
        ...targets.map((t) => ({ ...t, ...targetDir(dir(t.outputDir)) })),
      ],
      plugins: plugins as TspGenPlugin<L>[],
      templateDir: templateDir ? resolvePath(baseDir, templateDir) : undefined,
      emitterOptions: { ...options, ...(version === undefined ? {} : { version, "all-versions": version }) },
    });
  };
  if (options.version !== "all") return run();
  const loaded = await loadVersioning(program);
  if (loaded.failed) return;
  const versions = serviceVersions(program, loaded.versioning);
  // A version named "all" is selected like any other.
  if (versions.length === 0 || versions.includes("all")) return run();
  const clash = versions.find((v, i) => versions.findIndex((other) => versionKey(other) === versionKey(v)) < i);
  if (clash !== undefined) {
    reportDiagnostic(program, { code: "version-name-clash", format: { version: clash }, target: NoTarget });
    return;
  }
  for (const version of versions) await run(version);
}

/** What versions generated side by side must differ in: names become directories, packages and modules. */
function versionKey(version: string): string {
  return version.toLowerCase().replaceAll(/[^a-z0-9]+/g, "_");
}

/** `{project-root}` / `{emitter-output-dir}` interpolated; relative paths resolve against the project root. */
export function resolveOutputDir(spec: string, projectRoot: string, emitterOutputDir: string): string {
  const interpolated = spec.replaceAll(/\{(?:project-root|emitter-output-dir)\}/g, (match) =>
    match === "{project-root}" ? projectRoot : emitterOutputDir,
  );
  return normalizeDir(resolvePath(projectRoot, interpolated));
}
