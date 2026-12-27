import fs from "node:fs";
import path from "node:path";
import { hashText, ompAgentDir, readJsonState } from "./files.mjs";

export const BUILTIN_CATEGORY_TO_AGENT = {
    reading: "scout",
    review: "reviewer",
    security: "security-reviewer",
    coding: "task",
    summarization: "sonic",
};

export const SPECIALIST_SPECS = {
    debugging: {
        agent: "debugger",
        readOnly: false,
        spawns: ["scout"],
        summary: "Root-cause debugging specialist for bugs, crashes, leaks, regressions, and minimal verified fixes.",
    },
    architecture: {
        agent: "architect",
        readOnly: true,
        spawns: ["scout"],
        summary: "System architecture and design specialist for module boundaries, schemas, and trade-off analysis.",
    },
    frontend: {
        agent: "frontend",
        readOnly: false,
        spawns: ["scout"],
        summary: "Frontend and UI/UX specialist for components, layouts, styling, accessibility, and responsive flows.",
    },
    reversing: {
        agent: "reverser",
        readOnly: false,
        spawns: ["scout"],
        summary: "Reverse engineering specialist using Tern Disassembler and OMP native binary-analysis tools (read selectors + eval dsm namespace).",
    },
    testing: {
        agent: "tester",
        readOnly: false,
        spawns: ["scout"],
        summary: "Testing and QA specialist for deterministic unit/integration tests, edge cases, and verification.",
    },
    research: {
        agent: "researcher",
        readOnly: true,
        spawns: ["scout"],
        summary: "Deep multi-source research and synthesis specialist with evidence-backed conclusions.",
    },
    design: {
        agent: "designer",
        readOnly: false,
        spawns: [],
        summary: "Visual design specialist for diagrams, SVG, mockups, color systems, and typography.",
    },
    performance: {
        agent: "perf",
        readOnly: false,
        spawns: ["scout"],
        summary: "Performance optimization specialist for profiling, latency, memory, and throughput bottlenecks.",
    },
    devops: {
        agent: "devops",
        readOnly: false,
        spawns: [],
        summary: "DevOps, shell, CI/CD, Docker, and deployment automation specialist.",
    },
    data: {
        agent: "data",
        readOnly: false,
        spawns: [],
        summary: "Data, SQL, statistics, and numerical verification specialist.",
    },
    writing: {
        agent: "writer",
        readOnly: false,
        spawns: [],
        summary: "Documentation, README, changelog, and technical prose specialist.",
    },
    art: {
        agent: "artist",
        readOnly: false,
        spawns: [],
        summary: "Visual asset, illustration, and image generation specialist.",
    },
    "3d": {
        agent: "modeler-3d",
        readOnly: false,
        spawns: [],
        summary: "3D modeling, shaders, and Blender MCP specialist.",
    },
    automation: {
        agent: "automator",
        readOnly: false,
        spawns: [],
        summary: "Agent workflow, scripting, batch job, and integration specialist.",
    },
    brainstorming: {
        agent: "brainstormer",
        readOnly: true,
        spawns: [],
        summary: "Idea generation, naming, product concept, and alternatives specialist.",
    },
    translation: {
        agent: "translator",
        readOnly: false,
        spawns: [],
        summary: "Translation, localisation, and format conversion specialist.",
    },
};

export const EXTRA_CATEGORY_TO_AGENT = {
    general: "task",
};

const AGENT_TO_CATEGORY = {};
for (const [cat, ag] of Object.entries(BUILTIN_CATEGORY_TO_AGENT)) {
    AGENT_TO_CATEGORY[ag] = cat;
}

for (const [cat, spec] of Object.entries(SPECIALIST_SPECS)) {
    AGENT_TO_CATEGORY[spec.agent] = cat;
}

export const THINK_MAP = {
    fast: "low",
    balanced: "medium",
    deep: "high",
    low: "low",
    medium: "medium",
    high: "high",
    xhigh: "xhigh",
    max: "max",
    off: "off",
    minimal: "minimal",
};

export function routeSelector(routeObj, ompDefaults, mapProvider) {
    if (!routeObj || !routeObj.provider)
        return "";

    const prov = mapProvider(routeObj.provider);
    const model = String(routeObj.model || ompDefaults[prov] || "").trim();
    if (!model)
        return "";

    return model.includes("/") ? model : `${prov}/${model}`;
}

export function agentNameForCategory(categoryId) {
    if (BUILTIN_CATEGORY_TO_AGENT[categoryId])
        return BUILTIN_CATEGORY_TO_AGENT[categoryId];

    if (SPECIALIST_SPECS[categoryId])
        return SPECIALIST_SPECS[categoryId].agent;

    if (EXTRA_CATEGORY_TO_AGENT[categoryId])
        return EXTRA_CATEGORY_TO_AGENT[categoryId];

    const slug = String(categoryId || "")
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9-]+/g, "-")
        .replace(/^-+|-+$/g, "");
    return slug ? `prism-${slug}` : "task";
}

export function categoryForAgent(agentName) {
    const key = String(agentName || "").trim().toLowerCase();
    if (!key)
        return "coding";

    if (AGENT_TO_CATEGORY[key])
        return AGENT_TO_CATEGORY[key];

    if (key.startsWith("prism-"))
        return key.slice(6) || "general";

    return "coding";
}

export function mapProviderToOmp(providerId, availableIds) {
    const available = new Set(availableIds || []);
    if (!providerId || available.has(providerId))
        return providerId || "";

    const aliases = { claude: ["anthropic"], anthropic: ["claude"], openai: ["openai-codex", "openai"], gemini: ["google", "antigravity-cli"] };
    return (aliases[providerId] || []).find((alias) => available.has(alias)) || providerId;
}

export function routedCategory(cfg, agentName) {
    const matches = Object.keys(cfg.categories || {}).filter((id) => cfg.categories[id] && agentNameForCategory(id) === agentName);
    return matches.find((id) => !EXTRA_CATEGORY_TO_AGENT[id]) || matches[0] || "";
}

export function thinkingLevel(effort) {
    return THINK_MAP[String(effort || "balanced").toLowerCase()] || "medium";
}

export function routeCandidates(cfg, categoryId, mapProvider) {
    const category = cfg.categories?.[categoryId];
    const selectors = [category?.primary, category?.fallback].map((route) => routeSelector(route, cfg.ompDefaults || {}, mapProvider));
    return [...new Set(selectors)].filter(Boolean).map((selector) => ({ selector, level: thinkingLevel(category.effort) }));
}

export function agentRecordFile() {
    return path.join(ompAgentDir(), "agents", ".prism-managed.json");
}

export function ownsAgentFile(name, files = null) {
    let text = "";
    try {
        text = fs.readFileSync(path.join(ompAgentDir(), "agents", name), "utf8");
    } catch {
        return false;
    }

    const record = files ? { state: "ok", value: { files } } : readJsonState(agentRecordFile());
    const hasPrismLine = text.includes("Prism routed specialist for category");
    if (record.state === "unreadable")
        return hasPrismLine;

    const owned = record.value?.files;
    return Array.isArray(owned) ? owned.includes(name) && hasPrismLine : owned?.[name] === hashText(text);
}
