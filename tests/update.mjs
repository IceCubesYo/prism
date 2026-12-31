import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { cleanUp, isolatedEnv, prepare } from "./ui/run.mjs";

const place = prepare("fresh");
const socket = process.platform === "win32" ? `\\\\.\\pipe\\prism-update-${process.pid}` : path.join(place.root, "daemon.sock");
const env = isolatedEnv(place, { TERN_DAEMON_SOCKET: socket });
const installed = path.join(env.APPDATA, "Tern", "plugins", "prism");

function tern(...args) {
    const { status, stdout, stderr } = spawnSync("tern", args, { cwd: place.workspace, env, encoding: "utf8", timeout: 60000, windowsHide: true });
    return { ok: status === 0, text: `${stdout || ""}${stderr || ""}`.trim() };
}

function check(ok, what, details) {
    if (!ok)
        throw new Error(`${what}\n${details}`);

    process.stdout.write(`ok   ${what}\n`);
}

function engineStarts() {
    const file = path.join(place.root, "logs", "tern-daemon.log");
    return fs.existsSync(file) ? fs.readFileSync(file, "utf8").split("stdio RPC ready").length - 1 : 0;
}

async function untilEngineStarts(count) {
    const end = Date.now() + 30000;
    while (engineStarts() < count && Date.now() < end) {
        await new Promise((resolve) => setTimeout(resolve, 250));
    }

    return engineStarts() >= count;
}

let daemonClosed;
try {
    const before = tern("plugin", "list");
    check(before.text.startsWith("no plugins"), "the test runs apart from your own Tern", before.text);
    const first = tern("plugin", "install", place.plugin);
    check(first.ok, "Prism installs", first.text);
    const daemon = spawn("tern", ["daemon", "--socket", socket], { cwd: place.workspace, env, stdio: "ignore", windowsHide: true });
    daemonClosed = new Promise((resolve) => daemon.once("close", resolve));
    check(await untilEngineStarts(1), "its engine starts", tern("plugin", "list").text);

    const manifest = path.join(place.plugin, "plugin.toml");
    fs.writeFileSync(manifest, fs.readFileSync(manifest, "utf8").replace(/^version = .*$/m, 'version = "updated"'));
    const starts = engineStarts();
    const update = tern("plugin", "install", place.plugin, "--force");
    check(update.ok, "an update works while Prism runs", update.text);
    const after = tern("plugin", "list");
    check(/prism updated .* ready/.test(after.text), "Tern runs the new version", after.text);
    check(await untilEngineStarts(starts + 1), "the engine starts again", tern("plugin", "list").text);

    const removal = tern("plugin", "remove", "prism");
    check(removal.ok && !fs.existsSync(installed), "Prism can be removed while it runs", removal.text);
} catch (error) {
    process.stdout.write(`FAIL ${error.message}\n`);
    process.exitCode = 1;
} finally {
    if (daemonClosed) {
        tern("daemon", "stop", "--socket", socket);
        await daemonClosed;
    }

    cleanUp(place, false);
}
