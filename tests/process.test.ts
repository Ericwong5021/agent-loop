import test from "node:test";
import assert from "node:assert/strict";
import { spawnCollected } from "@/lib/process";

test("spawnCollected closes stdin when no input is provided", async () => {
  const result = await spawnCollected(process.execPath, [
    "-e",
    'process.stdin.resume(); process.stdin.on("end", () => process.stdout.write("stdin-closed"));',
  ]);

  assert.equal(result.code, 0);
  assert.equal(result.stdout, "stdin-closed");
});
