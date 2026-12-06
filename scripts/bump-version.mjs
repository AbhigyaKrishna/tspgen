// Bumps all workspace package versions in lockstep and updates the version badge in docs/compatibility.md.
// Usage: node scripts/bump-version.mjs <x.y.z | major | minor | patch> [--dry-run]
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(import.meta.url), "../..");
const PACKAGES_DIR = resolve(ROOT, "packages");
const COMPAT_DOC = resolve(ROOT, "docs/compatibility.md");
const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

function usage() {
  console.error("Usage: node scripts/bump-version.mjs <x.y.z | major | minor | patch> [--dry-run]");
  process.exit(1);
}

function readCurrentVersion() {
  const corePkg = JSON.parse(readFileSync(join(PACKAGES_DIR, "core", "package.json"), "utf8"));
  return String(corePkg.version);
}

export function resolveNextVersion(input, current) {
  const cleaned = input.startsWith("v") ? input.slice(1) : input;
  if (SEMVER_RE.test(cleaned)) return cleaned;

  const match = SEMVER_RE.exec(current);
  if (!match) {
    throw new Error(`Current version "${current}" is not valid semver`);
  }
  const major = Number.parseInt(match[1], 10);
  const minor = Number.parseInt(match[2], 10);
  const patch = Number.parseInt(match[3], 10);

  switch (cleaned) {
    case "major":
      return `${major + 1}.0.0`;
    case "minor":
      return `${major}.${minor + 1}.0`;
    case "patch":
      return `${major}.${minor}.${patch + 1}`;
    default:
      throw new Error(`Invalid version or bump kind: "${input}"`);
  }
}

export function bumpVersions(nextVersion, { dryRun = false } = {}) {
  const updated = [];
  const dirs = readdirSync(PACKAGES_DIR).toSorted((a, b) => a.localeCompare(b));

  for (const dir of dirs) {
    const pkgPath = join(PACKAGES_DIR, dir, "package.json");
    if (!existsSync(pkgPath)) continue;
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
    if (pkg.version !== nextVersion) {
      pkg.version = nextVersion;
      if (!dryRun) {
        writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);
      }
      updated.push(`packages/${dir}/package.json`);
    }
  }

  if (existsSync(COMPAT_DOC)) {
    const badgeVersion = encodeURIComponent(nextVersion).replaceAll("-", "--");
    const before = readFileSync(COMPAT_DOC, "utf8");
    const after = before.replace(
      /(<img src="https:\/\/img\.shields\.io\/badge\/tspgen-).+?(-4f46e5\?style=flat-square" alt="tspgen )[^"]+(" \/>)/,
      `$1${badgeVersion}$2${nextVersion}$3`,
    );
    if (after !== before) {
      if (!dryRun) {
        writeFileSync(COMPAT_DOC, after);
      }
      updated.push("docs/compatibility.md");
    }
  }

  return updated;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");
  const positional = args.filter((arg) => arg !== "--dry-run");
  if (positional.length !== 1) usage();

  const current = readCurrentVersion();
  const next = resolveNextVersion(positional[0], current);
  const updated = bumpVersions(next, { dryRun });

  const verb = dryRun ? "Would update" : "Updated";
  console.log(`${verb} ${updated.length} files (${current} -> ${next}).`);
  for (const file of updated) {
    console.log(`  - ${file}`);
  }
}
