// Compiles (Go, Kotlin, TypeScript) or imports (Python) everything run.mjs generated.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { availableParallelism } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(fileURLToPath(import.meta.url));

function run(command, args, options = {}) {
  return new Promise((resolve) =>
    execFile(command, args, { maxBuffer: 1 << 28, ...options }, (error, stdout, stderr) =>
      resolve({ ok: !error, output: stdout + stderr + (error?.code === "ENOENT" ? error.message : "") }),
    ),
  );
}

async function go(out, specs) {
  const failures = [];
  const queue = [...specs];
  let count = 0;
  await Promise.all(
    Array.from({ length: Math.max(1, availableParallelism() >> 1) }, async () => {
      for (let spec = queue.shift(); spec; spec = queue.shift()) {
        const dir = join(out, "go", spec);
        const entries = await readdir(dir, { recursive: true });
        // A nested spec's output lives below its parent's directory.
        const nested = specs.filter((s) => s.startsWith(`${spec}/`)).map((s) => s.slice(spec.length + 1));
        const mods = entries
          .filter((f) => /(^|[\\/])go\.mod$/.test(f) && !nested.some((n) => f.startsWith(`${n}/`)))
          .map((f) => dirname(join(dir, f)));
        const names = await Promise.all(
          mods.map(async (m) => /^module (\S+)/m.exec(await readFile(join(m, "go.mod"), "utf8"))[1]),
        );
        for (const mod of mods) {
          for (const [i, name] of names.entries())
            if (mods[i] !== mod) await run("go", ["mod", "edit", `-replace=${name}=${mods[i]}`], { cwd: mod });
          const result = await run("go", ["build", "./..."], {
            cwd: mod,
            env: { ...process.env, GOFLAGS: "-mod=mod", GOWORK: "off" },
          });
          count++;
          if (!result.ok) failures.push(`go ${mod}\n${result.output.slice(0, 1500)}`);
        }
      }
    }),
  );
  return { count: `${count} modules`, failures };
}

async function typescript(out) {
  const config = join(out, "tsconfig.json");
  await writeFile(
    config,
    JSON.stringify({
      compilerOptions: {
        strict: true,
        noEmit: true,
        target: "es2022",
        lib: ["es2023", "dom", "dom.iterable"],
        module: "esnext",
        moduleResolution: "bundler",
        skipLibCheck: true,
        jsx: "react-jsx",
        types: ["node"],
      },
      include: ["typescript/**/*.ts", "typescript/**/*.tsx"],
    }),
  );
  const tsc = join(
    dirname(createRequire(join(root, "../../package.json")).resolve("typescript/package.json")),
    "bin/tsc",
  );
  const result = await run(process.execPath, [tsc, "-p", config]);
  return { count: "all files", failures: result.ok ? [] : [`typescript\n${result.output.slice(0, 4000)}`] };
}

async function python(out, specs) {
  const script = join(out, "import_all.py");
  await writeFile(
    script,
    `import importlib, pkgutil, sys, traceback
from django.conf import settings
settings.configure(DEBUG=True, ROOT_URLCONF="none")
failed = count = 0
for root in sys.argv[1:]:
    for name in [n for n in sys.modules if n == "spec" or n.startswith("spec.")]:
        del sys.modules[name]
    sys.path.insert(0, root)
    importlib.invalidate_caches()
    try:
        for top in ("spec.models", "spec.client", "spec.fastapi_server", "spec.django_server"):
            package = importlib.import_module(top)
            for info in pkgutil.walk_packages(package.__path__, top + "."):
                if info.name.endswith("__main__"):
                    continue
                importlib.import_module(info.name)
                count += 1
    except Exception:
        failed += 1
        print(root)
        traceback.print_exc()
    sys.path.remove(root)
print(count, "modules")
sys.exit(1 if failed or not count else 0)
`,
  );
  const dirs = specs.map((spec) => join(out, "python", spec));
  const requirements = join(root, "../python/requirements.txt");
  const result = await run(
    "uv",
    [
      "run",
      "--no-project",
      "--python",
      "3.13",
      "--with-requirements",
      requirements,
      "python",
      "-W",
      "ignore",
      script,
      ...dirs,
    ],
    { cwd: out },
  );
  const count = /(\d+ modules)\s*$/m.exec(result.output)?.[1] ?? "no modules";
  return { count, failures: result.ok ? [] : [`python\n${result.output.slice(-4000)}`] };
}

/** Reuses e2e/kotlin's Gradle wrapper, versions and dependencies. */
async function kotlin(out) {
  const source = join(root, "../kotlin");
  const build = join(out, "kotlin-build");
  await mkdir(build, { recursive: true });
  for (const name of ["gradle", "gradlew"])
    if (existsSync(join(source, name))) await cp(join(source, name), join(build, name), { recursive: true });
  const script = (await readFile(join(source, "build.gradle.kts"), "utf8"))
    .replace(/^subprojects \{[\s\S]*?^\}\n?/m, "")
    .replace(/kotlin\.srcDirs\([^)]*\)/, () => `kotlin.srcDir(${JSON.stringify(join(out, "kotlin"))})`);
  await writeFile(join(build, "build.gradle.kts"), script);
  await writeFile(join(build, "settings.gradle.kts"), 'rootProject.name = "conformance"\n');
  await writeFile(join(build, "gradle.properties"), "org.gradle.jvmargs=-Xmx4g\nkotlin.daemon.jvmargs=-Xmx4g\n");
  const result = await run(join(build, "gradlew"), ["compileKotlin", "--console=plain", "-q"], { cwd: build });
  return {
    count: "all files",
    failures: result.ok
      ? []
      : [
          `kotlin\n${result.output
            .split("\n")
            .filter((l) => !l.startsWith("w:"))
            .join("\n")
            .slice(0, 4000)}`,
        ],
  };
}

/** Reuses e2e/java's Gradle wrapper, versions and dependencies. */
async function java(out, specs) {
  const source = join(root, "../java");
  const build = join(out, "java-build");
  await mkdir(build, { recursive: true });
  for (const name of ["gradle", "gradlew"])
    if (existsSync(join(source, name))) await cp(join(source, name), join(build, name), { recursive: true });
  const script = (await readFile(join(source, "build.gradle.kts"), "utf8")).replace(
    /java\.srcDirs\([\s\S]*?\)/,
    () => `java.srcDir(${JSON.stringify(join(out, "java"))})`,
  );
  await writeFile(join(build, "build.gradle.kts"), script);
  await writeFile(join(build, "settings.gradle.kts"), 'rootProject.name = "conformance-java"\n');
  await writeFile(join(build, "gradle.properties"), "org.gradle.jvmargs=-Xmx4g\n");
  const result = await run(join(build, "gradlew"), ["compileJava", "--console=plain", "-q"], { cwd: build });
  return { count: `${specs.length} specs`, failures: result.ok ? [] : [`java\n${result.output.slice(0, 6000)}`] };
}

/** Reuses e2e/rust's Cargo.toml and target cache to compile every Rust conformance spec in one pass. */
async function rust(out, specs) {
  const source = join(root, "../rust");
  const build = join(out, "rust-build");
  const srcDir = join(build, "src");
  await mkdir(srcDir, { recursive: true });
  const cargoToml = (await readFile(join(source, "Cargo.toml"), "utf8")).replace(
    'name = "tspgen-e2e-rust"',
    'name = "conformance-rust"',
  );
  await writeFile(join(build, "Cargo.toml"), cargoToml);
  if (existsSync(join(source, "Cargo.lock"))) {
    await cp(join(source, "Cargo.lock"), join(build, "Cargo.lock"));
  }
  const modLines = ["#![allow(dead_code, unused_imports, clippy::all)]"];
  for (const spec of specs) {
    const modName = `s_${spec.replaceAll(/[^a-zA-Z0-9]+/g, "_").toLowerCase()}`;
    const specDir = join(out, "rust", spec);
    const destDir = join(srcDir, modName);
    await mkdir(destDir, { recursive: true });
    for (const sub of ["models", "reqwest_client", "ureq_client", "axum_server", "actix_server"]) {
      const subSrc = join(specDir, sub);
      if (existsSync(subSrc)) await cp(subSrc, join(destDir, sub), { recursive: true });
    }
    await writeFile(
      join(destDir, "mod.rs"),
      "pub mod models;\npub mod reqwest_client;\npub mod ureq_client;\npub mod axum_server;\npub mod actix_server;\n",
    );
    modLines.push(`pub mod ${modName};`);
  }
  await writeFile(join(srcDir, "lib.rs"), `${modLines.join("\n")}\n`);
  const result = await run("cargo", ["check"], {
    cwd: build,
    env: { ...process.env, CARGO_TARGET_DIR: join(source, "target") },
  });
  return { count: `${specs.length} specs`, failures: result.ok ? [] : [`rust\n${result.output.slice(0, 6000)}`] };
}

export async function compileAll(out, specs) {
  let failed = 0;
  for (const [name, compile] of Object.entries({ go, typescript, python, kotlin, java, rust })) {
    const { count, failures } = await compile(out, specs);
    failures.forEach((failure) => console.error(failure));
    failed += failures.length;
    console.log(`${name}: ${count}, ${failures.length} failures`);
  }
  if (failed) process.exit(1);
}
