import fs from "node:fs";
import path from "node:path";
import { readText } from "./files.mjs";

const isWindows = process.platform === "win32";
const WINDOWS_EXTENSIONS = [".com", ".exe", ".bat", ".cmd"];
const BATCH_FILE = /\.(?:cmd|bat)$/i;
const CMD_SPECIAL = /[()\][%!^"`<>&|;, *?]/g;
const LONGEST_SHIM = 64 * 1024;
const SHIM_WORD = '(?:"[^"]*"|[^\\s"&|<>^()]+)';
const SHIM_LINES = [
    /^(?:|::.*|rem\b.*|echo off|setlocal|endlocal|goto (?::?start|:eof)|:(?:find_dp0|start)|call :find_dp0|exit \/b(?: %errorlevel%)?|\)|\) else \()$/i,
    /^if (?:not )?exist "[^"]*" \($/i,
    /^set "?(?:dp0|_prog|pathext|node_exe|np[mx]_cli_js|npm_prefix_js|npm_prefix_np[mx]_cli_js)=[^"&|<>]*"?$/i,
    /^for \/f "delims=" %%f in \('call "%node_exe%" "%(?:npm_prefix_js|np[mx]_cli_js)%"(?: prefix -g)?'\) do \($/i,
    new RegExp(`^(?:endlocal & goto #_undefined_# 2>nul \\|\\| title %comspec% & )?${SHIM_WORD}(?:\\s+${SHIM_WORD})*\\s+%\\*$`, "i"),
];

function isFullPath(file) {
    return isWindows ? /^(?:[a-z]:[\\/]|\\\\)/i.test(file) : file.startsWith("/");
}

function isProgramFile(file) {
    if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile())
        return false;

    if (isWindows)
        return true;

    try {
        fs.accessSync(file, fs.constants.X_OK);
        return true;
    } catch {
        return false;
    }
}

function withExtensions(file) {
    if (!isWindows || WINDOWS_EXTENSIONS.includes(path.extname(file).toLowerCase()))
        return [file];

    return WINDOWS_EXTENSIONS.map((extension) => `${file}${extension}`);
}

export function findProgram(name, extraDirs = []) {
    if (isFullPath(name))
        return withExtensions(name).find(isProgramFile) || "";

    if (/[\\/:]/.test(name))
        return "";

    const listed = (process.env.PATH || "").split(path.delimiter).map((dir) => dir.replace(/^"|"$/g, ""));
    const dirs = [...listed, ...extraDirs].filter(isFullPath);
    return dirs.flatMap((dir) => withExtensions(path.join(dir, name))).find(isProgramFile) || "";
}

export function systemProgram(name) {
    return path.join(process.env.SystemRoot || "C:\\Windows", "System32", name);
}

function readVariables(text) {
    const variables = new Map();
    for (const [, quoted, plain] of text.matchAll(/\bset\s+(?:"([^"\r\n]*)"|([^"\r\n&]*))/gi)) {
        const [name, ...value] = (quoted ?? plain).split("=");
        const key = name.trim().toLowerCase();
        variables.set(key, [...(variables.get(key) || []), value.join("=").trim()]);
    }

    return variables;
}

function expandToken(token, dir, variables, depth = 0) {
    const local = token.replace(/%~dp0/gi, () => `${dir}\\`);
    const name = /%([^%]+)%/.exec(local)?.[1];
    if (!name)
        return [local];

    if (depth > 4)
        return [];

    return (variables.get(name.toLowerCase()) || []).flatMap((value) => expandToken(local.replace(`%${name}%`, () => value), dir, variables, depth + 1));
}

function resolveShimLine(line, dir, variables) {
    const command = line.slice(0, line.lastIndexOf("%*")).split(/&|\|\|/).at(-1);
    const [program, ...rest] = [...command.matchAll(/"([^"]*)"|([^\s"@]+)/g)].map((match) => expandToken(match[1] ?? match[2], dir, variables));
    const file = (program || []).map((candidate) => findProgram(isFullPath(candidate) ? path.normalize(candidate) : candidate)).find((candidate) => candidate && !BATCH_FILE.test(candidate));
    const args = rest.map((candidates) => candidates.find((candidate) => !isFullPath(candidate) || fs.existsSync(candidate)));
    if (!file || args.includes(undefined))
        return null;

    return { file, args: args.map((arg) => (isFullPath(arg) ? path.normalize(arg) : arg)) };
}

function resolveShim(shim) {
    const size = fs.statSync(shim).size;
    const text = size > LONGEST_SHIM ? "" : readText(shim);
    const lines = text.split(/\r?\n/).map((line) => line.trim().replace(/^@/, ""));
    if (!lines.every((line) => SHIM_LINES.some((known) => known.test(line))))
        return null;

    const variables = readVariables(text);
    for (const line of lines) {
        const target = line.includes("%*") ? resolveShimLine(line, path.dirname(shim), variables) : null;
        if (target)
            return target;
    }

    return null;
}

function quoteForBatch(value) {
    const quoted = `"${value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, "$1$1")}"`;
    return quoted.replace(CMD_SPECIAL, "^$&").replace(CMD_SPECIAL, "^$&");
}

export function programCommand(program, args = [], extraDirs = []) {
    const file = findProgram(program, extraDirs);
    if (!file)
        return null;

    if (!isWindows || !BATCH_FILE.test(file))
        return { file, args, options: {} };

    const target = resolveShim(file);
    if (target)
        return { file: target.file, args: [...target.args, ...args], options: {} };

    if (args.some((arg) => /[\r\n\0]/.test(arg)))
        throw new Error(`${file} is a batch file, so it cannot receive text with line breaks.`);

    const line = [file.replace(CMD_SPECIAL, "^$&"), ...args.map(quoteForBatch)].join(" ");
    return { file: systemProgram("cmd.exe"), args: ["/d", "/s", "/c", `"${line}"`], options: { windowsVerbatimArguments: true } };
}
