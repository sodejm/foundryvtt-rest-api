import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const project = new URL("../", import.meta.url);
const sbomPath = new URL("sbom.cdx.json", project);
const registry = "--registry=https://registry.npmjs.org";

function readProjectFile(path) {
  return readFileSync(new URL(path, project), "utf8").replaceAll("\r\n", "\n");
}

function compareRefs(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

function inputDigest(path) {
  return createHash("sha256").update(readProjectFile(path)).digest("hex");
}

function generateSbom() {
  const { name, version, packageManager } = JSON.parse(readProjectFile("package.json"));
  const module = JSON.parse(readProjectFile("src/module.json"));
  if (module.id !== name || module.version !== version) {
    throw new Error("The module ID and version must match package.json.");
  }

  const inputs = ["pnpm-lock.yaml", "pnpm-workspace.yaml"].map((path) => [path, inputDigest(path)]);

  execFileSync(
    "pnpm",
    ["install", "--lockfile-only", "--frozen-lockfile", "--ignore-scripts", "--ignore-pnpmfile", registry],
    { cwd: project, stdio: "inherit" },
  );

  const output = execFileSync(
    "pnpm",
    ["sbom", "--lockfile-only", "--sbom-format", "cyclonedx", "--sbom-spec-version", "1.6", "--sbom-type", "application", registry],
    { cwd: project, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
  );
  for (const [path, digest] of inputs) {
    if (inputDigest(path) !== digest) {
      throw new Error(`${path} changed while verifying the lockfile. Commit the updated inputs and regenerate the SBOM.`);
    }
  }
  const sbom = JSON.parse(output);
  const tool = sbom.metadata.tools.components[0];
  if (`${tool.name}@${tool.version}` !== packageManager) {
    throw new Error(`Generate the SBOM with ${packageManager}.`);
  }

  // Keep identical lockfile inventories byte-stable across runs.
  delete sbom.serialNumber;
  delete sbom.metadata.timestamp;
  sbom.components.sort((left, right) => compareRefs(left["bom-ref"], right["bom-ref"]));
  sbom.dependencies.sort((left, right) => compareRefs(left.ref, right.ref));
  for (const dependency of sbom.dependencies) dependency.dependsOn.sort();
  sbom.metadata.properties = [
    ...(sbom.metadata.properties ?? []),
    ...inputs.map(([path, value]) => ({ name: `foundry-rest-api:sbom:sha256:${path}`, value })),
  ];
  return `${JSON.stringify(sbom, null, 2)}\n`;
}

try {
  const [mode, ...extra] = process.argv.slice(2);
  if (!["--write", "--check"].includes(mode) || extra.length) {
    throw new Error("Usage: node scripts/sbom.mjs --write|--check");
  }
  if (mode === "--check" && !existsSync(sbomPath)) {
    throw new Error("The SBOM is missing. Run pnpm run sbom and commit sbom.cdx.json.");
  }

  const expected = generateSbom();
  if (mode === "--write") {
    writeFileSync(sbomPath, expected);
  } else if (readProjectFile("sbom.cdx.json") !== expected) {
    throw new Error("The SBOM is stale. Run pnpm run sbom and commit sbom.cdx.json.");
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
