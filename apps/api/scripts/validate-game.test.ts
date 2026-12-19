import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, test } from "vitest";

const apiRoot = resolve(import.meta.dirname, "..");

test("validate-game reports each file's errors without crashing on a missing name or non-object JSON", () => {
  const dir = mkdtempSync(join(tmpdir(), "searchlight-validate-game-"));
  const files = {
    "missing-name": JSON.stringify({ serverId: "12345" }),
    "non-object": JSON.stringify(["not", "an", "object"]),
    null: "null",
    valid: JSON.stringify({
      name: "Paris 2026",
      serverId: "12345",
      map: { center: [2.35, 48.85], playArea: { type: "FeatureCollection", features: [] } },
      hidingZones: { features: { type: "FeatureCollection", features: [] } },
    }),
  };
  try {
    const paths = Object.entries(files).map(([name, json]) => {
      const path = join(dir, `${name}.game.json`);
      writeFileSync(path, json);
      return path;
    });
    const res = spawnSync(
      resolve(apiRoot, "node_modules/.bin/tsx"),
      [resolve(apiRoot, "scripts/validate-game.ts"), ...paths],
      { cwd: apiRoot, encoding: "utf8" },
    );
    expect(res.status).toBe(1);
    expect(res.stderr).not.toContain("TypeError");
    for (const name of ["missing-name", "non-object", "null"]) {
      expect(res.stderr).toContain(`✗ ${name}.game.json`);
    }
    expect(res.stderr).toContain("[SCHEMA_VALIDATION_ERROR] /: Expected object");
    expect(res.stdout).toContain("✓ paris-2026 (Paris 2026)");
    expect(res.stderr).toContain("3 game(s) failed validation.");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
