import fs from "node:fs";
import path from "node:path";
import { createWorktree, finishWorktree } from "../../lib/worktree.mjs";

const [runId, cwd] = process.argv.slice(2);
const copy = await createWorktree({ runId, cwd });
fs.writeFileSync(path.join(copy.dir, "edited.txt"), "by the agent\n");
fs.promises.rm = async (dir) => {
    fs.rmSync(path.join(dir, "sub"), { recursive: true });
    fs.rmSync(path.join(dir, "staged.txt"));
    fs.writeSync(1, "half deleted\n");
    process.kill(process.pid, "SIGKILL");
};
await finishWorktree(runId);
