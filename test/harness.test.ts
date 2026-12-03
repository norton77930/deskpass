import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { approvalEvents, connectServer, logEvents } from "./harness.ts";

// The shared log reader reads every log file in the case's log folder, whatever day the file is
// dated: a run that crosses midnight, or a file from another day, is still read.
test("the log reader reads a log file dated another day", async () => {
  const harness = await connectServer();
  try {
    const logs = join(harness.dir, "logs");
    await mkdir(logs, { recursive: true });
    const approval = { time: "2020-01-01T00:00:00.000Z", session: "s", event: "approval", channel: "form", answer: "accept" };
    const call = { time: "2020-01-01T00:00:01.000Z", session: "s", event: "tool_call", tool: "computer_click" };
    await writeFile(join(logs, "2020-01-01.jsonl"), `${JSON.stringify(approval)}\n${JSON.stringify(call)}\n`, "utf8");
    assert.deepEqual(await approvalEvents(harness), [approval]);
    assert.deepEqual(await logEvents(harness, "tool_call"), [call]);
    assert.deepEqual(await logEvents(harness), [approval, call]);
  } finally {
    await harness.close();
  }
});
