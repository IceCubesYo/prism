import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { after, test } from "node:test";
import { findProgram, programCommand, systemProgram } from "../lib/programs.mjs";
import { isolateHome, put, removeHome } from "./run-fixtures.mjs";

const home = isolateHome("programs");
const windowsOnly = { skip: process.platform !== "win32" };
const extension = process.platform === "win32" ? ".exe" : "";
const nasty = ["plain", "", 'a" & echo INJECTED>injected.txt & "', "%PATH%", "^caret^ | more", "trailing\\", 'say \\"hi\\"', "ünïcode (x)!"];

after(() => removeHome(home));

function received(command) {
    const result = spawnSync(command.file, command.args, { ...command.options, cwd: home.work, encoding: "utf8" });
    return JSON.parse(result.stdout);
}

function shim(name, text) {
    const file = path.join(home.base, "bin", name);
    put(file, text.replaceAll("\n", "\r\n"));
    return file;
}

test("programs are found only in absolute PATH entries, never in the working folder", () => {
    const previous = [process.env.PATH, process.cwd()];
    put(path.join(home.work, `tool${extension}`), "");
    fs.chmodSync(path.join(home.work, `tool${extension}`), 0o755);
    process.chdir(home.work);
    try {
        process.env.PATH = [".", "", "relative"].join(path.delimiter);
        assert.equal(findProgram("tool"), "");
        process.env.PATH = home.work;
        assert.equal(findProgram("tool"), path.join(home.work, `tool${extension}`));
        assert.equal(findProgram("./tool"), "");
    } finally {
        process.env.PATH = previous[0];
        process.chdir(previous[1]);
    }
});

test("system programs have an absolute path", windowsOnly, () => {
    assert.ok(fs.existsSync(systemProgram("taskkill.exe")));
});

test("npm, npx and pnpm shims start node directly and pass every argument unchanged", windowsOnly, () => {
    put(path.join(home.base, "bin", "node_modules", "tool", "cli.mjs"), "console.log(JSON.stringify(process.argv.slice(2)));");
    const shims = {
        npm: '@ECHO off\nGOTO start\n:find_dp0\nSET dp0=%~dp0\nEXIT /b\n:start\nSETLOCAL\nCALL :find_dp0\n\nIF EXIST "%dp0%\\node.exe" (\n  SET "_prog=%dp0%\\node.exe"\n) ELSE (\n  SET "_prog=node"\n  SET PATHEXT=%PATHEXT:;.JS;=;%\n)\n\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\tool\\cli.mjs" %*\n',
        npx: ':: Created by npm\n@ECHO OFF\nSETLOCAL\nSET "NODE_EXE=%~dp0\\node.exe"\nIF NOT EXIST "%NODE_EXE%" (\n  SET "NODE_EXE=node"\n)\nSET "NPX_CLI_JS=%~dp0\\node_modules\\tool\\cli.mjs"\n"%NODE_EXE%" "%NPX_CLI_JS%" %*\n',
        pnpm: '@SETLOCAL\n@IF EXIST "%~dp0\\node.exe" (\n  "%~dp0\\node.exe"  "%~dp0\\node_modules\\tool\\cli.mjs" %*\n) ELSE (\n  @SET PATHEXT=%PATHEXT:;.JS;=;%\n  node  "%~dp0\\node_modules\\tool\\cli.mjs" %*\n)\n',
    };
    for (const [name, text] of Object.entries(shims)) {
        const command = programCommand(shim(`${name}-tool.cmd`, text), [...nasty, "two\nlines"]);
        assert.match(path.basename(command.file), /^node\.exe$/i, name);
        assert.deepEqual(received(command), [...nasty, "two\nlines"], name);
    }
});

test("a wrapper the user wrote keeps its variables and folder", windowsOnly, () => {
    const script = path.join(home.base, "bin", "report.mjs");
    put(script, "console.log(JSON.stringify([process.env.MY_PROXY, process.cwd(), ...process.argv.slice(2)]));");
    const elsewhere = path.join(home.base, "elsewhere");
    fs.mkdirSync(elsewhere);
    const file = shim("wrapper.cmd", `@echo off\nset MY_PROXY=http://proxy\ncd /d "${elsewhere}"\n"${process.execPath}" "%~dp0report.mjs" %*\n`);
    assert.deepEqual(received(programCommand(file, nasty)), ["http://proxy", elsewhere, ...nasty]);
});

test("an unknown batch file gets its arguments unchanged and runs nothing else", windowsOnly, () => {
    const script = path.join(home.base, "bin", "node_modules", "tool", "cli.mjs");
    put(script, "console.log(JSON.stringify(process.argv.slice(2)));");
    const file = shim("odd tool.cmd", `@echo off\nif 1==1 "${process.execPath}" "%ODD_SCRIPT%" %*\n`);
    process.env.ODD_SCRIPT = script;
    const command = programCommand(file, nasty);
    assert.equal(command.file, systemProgram("cmd.exe"));
    assert.deepEqual(received(command), nasty);
    assert.ok(!fs.existsSync(path.join(home.work, "injected.txt")));
    assert.throws(() => programCommand(file, ["two\nlines"]), /line breaks/);
});
