import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "../../..");
const VENV = join(ROOT, ".vitest/python");
const REQUIREMENTS = ["pydantic>=2.11", "fastapi>=0.115", "httpx>=0.28", "django>=5.1"];
const FIXTURES = join(import.meta.dirname, "fixtures");

let cached: string | null | undefined;

/**
 * A Python with pydantic, FastAPI, Django and httpx: `TSPGEN_PYTHON`, else a venv under `.vitest/python` that uv
 * creates on first use. Undefined (runtime tests skip) when neither is available.
 */
export function pythonInterpreter(): string | undefined {
  if (cached !== undefined) return cached ?? undefined;
  const configured = process.env.TSPGEN_PYTHON;
  if (configured) return (cached = configured);
  const python = join(VENV, "bin/python");
  try {
    if (!existsSync(python)) execFileSync("uv", ["venv", "-q", VENV, "-p", "3.13"], { stdio: "pipe" });
    execFileSync("uv", ["pip", "install", "-q", ...REQUIREMENTS], {
      stdio: "pipe",
      env: { ...process.env, VIRTUAL_ENV: VENV },
    });
    execFileSync(python, ["-c", "import pydantic, fastapi, django, httpx"], { stdio: "pipe" });
    return (cached = python);
  } catch {
    cached = null;
    return undefined;
  }
}

/** Writes emitted files plus the Python fixtures to a temporary directory and runs `script` there. */
export function runPython(outputs: Record<string, string>, script: string, args: string[] = []): string {
  const python = pythonInterpreter();
  if (!python) throw new Error("no Python interpreter");
  const dir = mkdtempSync(join(tmpdir(), "tspgen-python-"));
  try {
    for (const [path, content] of Object.entries(outputs)) {
      const file = join(dir, path);
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, content);
    }
    for (const name of readdirSync(FIXTURES)) if (name.endsWith(".py")) cpSync(join(FIXTURES, name), join(dir, name));
    try {
      return execFileSync(python, ["-W", "ignore", script, ...args], {
        cwd: dir,
        encoding: "utf8",
        stdio: "pipe",
        timeout: 120000,
      });
    } catch (error) {
      const failure = error as Error & { stdout?: string; stderr?: string };
      throw new Error(`${failure.message}\n${failure.stdout ?? ""}\n${failure.stderr ?? ""}`, { cause: error });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export const FEATURES_SPEC = join(ROOT, "e2e/spec/features.tsp");
export const HTTP_SPEC = join(FIXTURES, "http.tsp");
