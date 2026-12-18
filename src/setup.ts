import fs from 'node:fs/promises';
import path from 'node:path';

// Files that make every Claude Code session in a repo load MVPlanner, and tell agents what to do when it hasn't.

// autoUpdate: third-party marketplaces don't update by themselves unless asked to.
export const MARKETPLACE = { source: { source: 'github', repo: 'sirashton/MVPlanner' }, autoUpdate: true };
const PLUGIN = 'mvplanner@mvplanner';
export const CLAUDE_MD_MARKER = '<!-- mvplanner -->';

export const CLAUDE_MD_SECTION = `${CLAUDE_MD_MARKER}
## Planning: MVPlanner

This repository is planned in MVPlanner. The live plan is on the \`mvplanner/plan\` branch, and other agents, in other sessions and projects, are working from it at the same time.

Every session should start with an "MVPlanner:" briefing that gives you an agent id and the next tasks. If yours didn't, the MVPlanner plugin isn't loaded:

1. Don't edit code yet. Without the plugin you can't see what other agents have claimed.
2. Tell the human, and suggest \`/plugin install mvplanner@mvplanner\` (or, for cloud sessions, adding \`claude plugin marketplace add sirashton/MVPlanner && claude plugin install mvplanner@mvplanner\` to the environment's setup script).
3. Never read, edit or commit a \`plan.json\` in the checkout.

Standing rules: the briefing also lists the standing rules the humans set for this repo (\`mvplan rules\` shows them). They are requirements, not background: follow them, put the ones that apply in every subagent's prompt, and when a human states a new way of working, record it with \`rule_add\` (or \`mvplan rule add\`) instead of only in your notes.
`;

// Catches pull requests from agents working without the plugin: each must name a claimed or complete task.
export const PR_WORKFLOW = `name: MVPlanner

on:
  pull_request:
    types: [opened, edited, synchronize, reopened]

jobs:
  task:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          fetch-depth: 2
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: git clone --depth 1 https://github.com/sirashton/MVPlanner "$RUNNER_TEMP/mvplanner"
      - name: The PR names a claimed or complete MVPlanner task and leaves plan.json alone
        run: node "$RUNNER_TEMP/mvplanner/plugin/dist/cli.js" check-pr
      - name: Every MVP() and TODO() marker names an open task
        run: node "$RUNNER_TEMP/mvplanner/plugin/dist/cli.js" check
`;

export const SETUP_FILES = ['.claude/settings.json', 'CLAUDE.md', '.github/workflows/mvplanner.yml'] as const;

// The setup files as they should be, given what is there now (undefined = missing). Returns only files that change.
export function setupFileChanges(current: Record<string, string | undefined>): Record<string, string> {
    const changes: Record<string, string> = {};

    const settings = JSON.parse(current['.claude/settings.json'] ?? '{}') as {
        extraKnownMarketplaces?: Record<string, unknown>;
        enabledPlugins?: Record<string, boolean>;
    };
    const known = settings.extraKnownMarketplaces?.mvplanner as { autoUpdate?: boolean } | undefined;
    if (!known || known.autoUpdate === undefined || settings.enabledPlugins?.[PLUGIN] !== true) {
        settings.extraKnownMarketplaces = { ...settings.extraKnownMarketplaces, mvplanner: { ...MARKETPLACE, ...known } };
        settings.enabledPlugins = { ...settings.enabledPlugins, [PLUGIN]: true };
        changes['.claude/settings.json'] = `${JSON.stringify(settings, null, 2)}\n`;
    }

    const existing = current['CLAUDE.md'] ?? '';
    if (!existing.includes(CLAUDE_MD_MARKER)) {
        changes['CLAUDE.md'] = existing ? `${existing.trimEnd()}\n\n${CLAUDE_MD_SECTION}` : CLAUDE_MD_SECTION;
    }
    if (current['.github/workflows/mvplanner.yml'] === undefined) {
        changes['.github/workflows/mvplanner.yml'] = PR_WORKFLOW;
    }
    return changes;
}

export async function writeRepoSetup(root: string): Promise<string[]> {
    const current: Record<string, string | undefined> = {};
    for (const file of SETUP_FILES) {
        current[file] = await fs.readFile(path.join(root, file), 'utf-8').catch(() => undefined);
    }
    const changes = setupFileChanges(current);
    for (const [file, content] of Object.entries(changes)) {
        await fs.mkdir(path.dirname(path.join(root, file)), { recursive: true });
        await fs.writeFile(path.join(root, file), content);
    }
    return Object.keys(changes);
}
