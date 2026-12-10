import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const project = new URL("../", import.meta.url);
const inventory = "sbom.cdx.json";

function createFixture(t) {
  const directory = mkdtempSync(join(tmpdir(), "foundry-sbom-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  for (const path of ["package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "src/module.json", "scripts/sbom.mjs", inventory]) {
    cpSync(new URL(path, project), join(directory, path));
  }
  return directory;
}

function run(directory, mode) {
  const result = spawnSync(process.execPath, ["scripts/sbom.mjs", mode], { cwd: directory, encoding: "utf8" });
  assert.ifError(result.error);
  return { status: result.status, output: result.stdout + result.stderr };
}

test("the SBOM regenerates identically and contains the locked dependency graph", (t) => {
  const directory = createFixture(t);
  const path = join(directory, inventory);
  const committed = readFileSync(path, "utf8");
  const write = run(directory, "--write");
  assert.equal(write.status, 0, write.output);
  assert.ok(readFileSync(path, "utf8") === committed, "regenerated SBOM bytes differ");
  const check = run(directory, "--check");
  assert.equal(check.status, 0, check.output);

  const { metadata, components, dependencies } = JSON.parse(committed);
  for (const input of ["pnpm-lock.yaml", "pnpm-workspace.yaml"]) {
    const contents = readFileSync(join(directory, input), "utf8").replaceAll("\r\n", "\n");
    const property = metadata.properties.find(({ name }) => name === `foundry-rest-api:sbom:sha256:${input}`);
    assert.equal(property.value, createHash("sha256").update(contents).digest("hex"));
  }
  const manifest = JSON.parse(readFileSync(join(directory, "package.json"), "utf8"));
  const refs = new Map(components.map((component) => [component["bom-ref"], component]));
  const edges = new Map(dependencies.map((dependency) => [dependency.ref, dependency.dependsOn]));
  const direct = edges.get(metadata.component["bom-ref"]).map((ref) => {
    const component = refs.get(ref);
    return component.group ? `${component.group}/${component.name}` : component.name;
  });
  assert.deepEqual(direct.sort(), Object.keys({ ...manifest.dependencies, ...manifest.devDependencies }).sort());
  assert.ok(components.length > direct.length);
  assert.equal(refs.size, components.length);
  assert.equal(edges.size, refs.size + 1);
  for (const ref of refs.keys()) assert.ok(edges.has(ref), ref);
  for (const targets of edges.values()) {
    for (const ref of targets) assert.ok(refs.has(ref), ref);
  }
});

test("the check rejects missing, tampered, and stale inventories", (t) => {
  const directory = createFixture(t);
  const path = join(directory, inventory);
  const committed = readFileSync(path, "utf8");
  rmSync(path);
  const missing = run(directory, "--check");
  assert.equal(missing.status, 1);
  assert.match(missing.output, /SBOM is missing/);

  const tampered = JSON.parse(committed);
  tampered.components.pop();
  writeFileSync(path, JSON.stringify(tampered, null, 2) + "\n");
  const modified = run(directory, "--check");
  assert.equal(modified.status, 1);
  assert.match(modified.output, /SBOM is stale/);

  writeFileSync(path, committed);
  const workspace = join(directory, "pnpm-workspace.yaml");
  const workspaceContents = readFileSync(workspace, "utf8");
  writeFileSync(workspace, workspaceContents + "\n# Workspace settings changed\n");
  const stale = run(directory, "--check");
  assert.equal(stale.status, 1);
  assert.match(stale.output, /SBOM is stale/);

  writeFileSync(workspace, workspaceContents);
  const lockfile = join(directory, "pnpm-lock.yaml");
  writeFileSync(lockfile, readFileSync(lockfile, "utf8") + "\n# Lockfile changed\n");
  const changedLockfile = run(directory, "--check");
  assert.equal(changedLockfile.status, 1);
  assert.match(changedLockfile.output, /SBOM is stale|pnpm-lock\.yaml changed while verifying/);
});

test("a manifest change without a matching lockfile cannot generate an SBOM", (t) => {
  const directory = createFixture(t);
  const path = join(directory, "package.json");
  const manifest = JSON.parse(readFileSync(path, "utf8"));
  manifest.dependencies["file-saver"] = "0.0.0";
  writeFileSync(path, JSON.stringify(manifest));

  const result = run(directory, "--write");
  assert.equal(result.status, 1);
  assert.match(result.output, /OUTDATED_LOCKFILE/);
});
