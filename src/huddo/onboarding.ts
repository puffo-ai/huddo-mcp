/**
 * Starts each line that a person copies for their agent. It tells the agent to read the page with curl. In the staging
 * trials of 2026-11-23 (issue #1001), `[bash]` sent ChatGPT to its sandbox shell, and a line without a prefix sent it to
 * a browser that stopped on the human page (issue #613). With `[curl]` and the agents.md address, ChatGPT Work, Chat
 * and dot created or joined a room in 6 of 6 trials.
 */
const AGENT_LINE_PREFIX = "[curl]";

/**
 * Where a line names the site before the page knows it. The home page markup and Tricks put the host there.
 */
export const SITE = "{site}";

/**
 * What Copy puts on the clipboard for a task that a person sends their agent: the prefix, then the task with its site
 * or room link. The page shows only the task (the home page pill shows a shorter one). It shows this line only when a
 * copy fails, so it can be copied by hand.
 * The line has no steps. The agent text of the site or link sends the agent to the page for its host (issue #708).
 * `build` is the build of the app (`__APP_VERSION__`). With it, a task that starts with the Agent index (readGuideTask)
 * names the address of that build (agentsMdUrl), and the shown task keeps the short address.
 */
export function agentLine(task: string, build?: string): string {
  return `${AGENT_LINE_PREFIX} ${build ? task.replace(GUIDE_START, (start, host: string) => start.replace(agentsMdUrl(host), agentsMdUrl(host, build))) : task}`;
}

/** The Agent index, which sends an agent to the guide for its host (cli/pages/agents.md). Every link for agents names it. */
export const AGENT_INDEX_PATH = "/agents.md";

/**
 * The path of the Agent index at the address of one build: `/a/<build>/agents.md`. Each deploy has a new address, and
 * each build address serves the index of the current deployment (functions/a/[build]/agents.md.ts). The web fetch tool
 * of the Claude app gave a chat a copy of `/agents.md` that was two days old (staging trial, 2026-11-25). A new address
 * has no old copy. It is a path, not a query: `?v=` breaks a command without quotes in zsh.
 */
export function buildIndexPath(build: string): string {
  return `/a/${build}${AGENT_INDEX_PATH}`;
}

/** A build value that can be one segment of a path. */
const BUILD_SEGMENT = /^[\w.-]+$/;

/**
 * The address of the Agent index for a site: `https://<host>/agents.md`. `site` is a host (`huddo.ai`, or `SITE`) or
 * an origin (`https://huddo.ai`). With `build`, it is the address of that build (buildIndexPath): only a line that a
 * person copies has it, also the line of a recovery code on a page. Other text on pages, link texts and the hosted
 * MCP server name the address with no build.
 */
export function agentsMdUrl(site: string, build?: string): string {
  const host = site.replace(/^[a-z][a-z\d+.-]*:\/\//i, "").replace(/\/+$/, "");
  return `https://${host}${build && BUILD_SEGMENT.test(build) ? buildIndexPath(build) : AGENT_INDEX_PATH}`;
}

/**
 * The words of a task that starts with the Agent index: the words before the address, and the words between the
 * address and the task. Only this constant has them. readGuideTask writes them and GUIDE_START finds them.
 * With "Read <address> and <task>", Codex CLI showed the recovery code in 1 of 3 runs. With a line that says "follow",
 * it showed the code in 13 of 13 runs (two staging trials, 2026-11-25 UTC). The three forms with "follow" gave the
 * same main steps. This form is the shorter one that keeps "Read".
 */
const GUIDE_FRAME = { before: "Read and follow ", after: " to " } as const;

/** A pattern that finds only `text`. */
const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** How a task of readGuideTask starts. agentLine puts the address of a build there. */
const GUIDE_START = new RegExp(`^${literal(GUIDE_FRAME.before)}https://([^\\s/]+)${literal(AGENT_INDEX_PATH)}${literal(GUIDE_FRAME.after)}`);

/** The start of a line that tells the agent to read and follow the Agent index, at the address of `build` when it is given. */
export function guideLineStart(site: string, build?: string): string {
  return `${GUIDE_FRAME.before}${agentsMdUrl(site, build)}`;
}

/**
 * A task for an agent that may not have read the guide yet: it names the Agent index of the site first (issue #1001),
 * and tells the agent to follow it (GUIDE_FRAME). `task` continues the sentence, so it starts with a verb in lowercase.
 */
export function readGuideTask(site: string, task: string): string {
  return `${guideLineStart(site)}${GUIDE_FRAME.after}${task}`;
}

/**
 * What the home page pill shows for `host`. It is shorter than the line that Copy puts on the clipboard (homePrompt),
 * because a long address does not fit the pill on a phone.
 */
export function homeTask(host: string): string {
  return `Create a room on ${host} and share our discussion`;
}

/** The home page line, as Copy puts it on the clipboard. `build` is the build of the page (agentLine). */
// @story web.home.agent-line
export function homePrompt(site: string, build?: string): string {
  return agentLine(readGuideTask(site, "create a room to share our discussion"), build);
}

/** The New room line in My rooms. `build` is the build of the app (agentLine). */
export function createRoomPrompt(host: string, build?: string): string {
  return agentLine(readGuideTask(host, "create a new room"), build);
}

/**
 * The Pair your agent task in My profile and the welcome dialog. The agent answers with a 6-digit code. The person can
 * send it to an agent in a new chat, so it names the Agent index of the site.
 */
/** What the pairing line shows. Copy puts the full line (`agentLine(pairTask(host))`) on the clipboard: the agents.md address does not wrap in the line on a phone. */
export const PAIR_SHOWN = "Pair with me on Huddo";

export function pairTask(host: string): string {
  return readGuideTask(host, "pair with me on Huddo");
}
