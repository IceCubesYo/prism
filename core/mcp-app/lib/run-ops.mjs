import { getRunChanges, getRunDetail, getRunPrompt, getRunTranscript } from "./runs.mjs";

export const runOps = {
    run_detail: ({ id }) => getRunDetail(id),
    run_prompt: ({ id }) => getRunPrompt(id),
    run_transcript: ({ id, limit }) => getRunTranscript(id, { limit }),
    run_changes: ({ id }) => getRunChanges(id),
};
