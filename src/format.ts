import { computeDoMore, criticalPath, nextTasks, overallLevel } from './core/domore.ts';
import type { NextTask } from './core/domore.ts';
import { isClaimStale } from './core/ops.ts';
import { META_RULE, activeRules } from './core/rules.ts';
import type { Plan, Rule, Task } from './core/types.ts';

const STATUS_MARK: Record<string, string> = { 'Not Started': ' ', 'In Progress': '~', Complete: 'x', Blocked: '!' };

function badges(task: Task): string {
    const parts: string[] = [];
    if (task.claimedBy) {
        parts.push(`claimed by ${task.claimedBy.agent}`);
    }
    if (task.proposed) {
        parts.push('proposed');
    }
    if (task.deferred) {
        parts.push('deferred');
    }
    if (task.dependsOn?.length) {
        parts.push(`needs ${task.dependsOn.join(', ')}`);
    }
    return parts.length ? `  (${parts.join('; ')})` : '';
}

// A tree view. By default it shows the critical path and anything claimed; all = every task.
export function renderTree(plan: Plan, options: { all?: boolean } = {}): string {
    const doMore = computeDoMore(plan.root);
    const onPath = criticalPath(plan, doMore);
    const lines: string[] = [];
    let hidden = 0;
    const visit = (task: Task, depth: number) => {
        const marker = onPath.has(task.id) ? '*' : ' ';
        lines.push(`${'  '.repeat(depth)}[${STATUS_MARK[task.status] ?? '?'}]${marker}${task.id} ${task.name} — ${task.mscw}, do more: ${doMore.get(task.id)}${badges(task)}`);
        for (const sub of task.subtasks ?? []) {
            const interesting = options.all || onPath.has(sub.id) || sub.claimedBy || sub.status === 'In Progress';
            if (interesting) {
                visit(sub, depth + 1);
            } else {
                hidden += 1;
            }
        }
    };
    visit(plan.root, 0);
    const header = `${plan.root.name}: ${describeLevel(overallLevel(plan))} (revision ${plan.revision})`;
    const footer = hidden && !options.all ? `\n(${hidden} branches off the critical path hidden; use --all to see them)` : '';
    return `${header}\n[ ] not started  [~] in progress  [x] complete  [!] blocked  * critical path\n\n${lines.join('\n')}${footer}`;
}

export function describeLevel(level: string): string {
    switch (level) {
        case 'Must': return 'Must work remains';
        case 'Should': return 'done all we Must; Should work remains';
        case 'Could': return 'done all we Must and Should; Could work remains';
        case "Won't": return "done all we Must, Should and Could; only Won't items are left";
        default: return 'everything is done';
    }
}

export function renderTask(plan: Plan, task: Task, path?: string): string {
    const doMore = computeDoMore(plan.root);
    const lines = [`${task.id} ${task.name}`];
    if (path) {
        lines.push(`Path: ${path}`);
    }
    lines.push(`Status: ${task.status}. Priority: ${task.mscw} (relative to its parent). Do more: ${doMore.get(task.id)}.`);
    if (task.need) {
        lines.push(`Need it meets: ${task.need}`);
    }
    if (task.serves) {
        lines.push(`Serves: ${task.serves}`);
    }
    if (task.raiseParent) {
        lines.push(`Asks to raise a parent: ${task.raiseParent}`);
    }
    if (task.description) {
        lines.push(`Description: ${task.description}`);
    }
    if (task.claimedBy) {
        lines.push(`Claimed by ${task.claimedBy.agent}${task.claimedBy.branch ? ` on ${task.claimedBy.branch}` : ''} at ${task.claimedBy.at}.${task.claimedBy.session ? ` Session: ${task.claimedBy.session}` : ''}`);
    }
    if (task.acceptance?.length) {
        lines.push('Acceptance criteria:');
        task.acceptance.forEach((c, i) => lines.push(`  ${i}. [${c.done ? 'x' : ' '}] ${c.text}`));
    }
    if (task.dependsOn?.length) {
        lines.push(`Depends on: ${task.dependsOn.join(', ')}`);
    }
    if (task.deferred) {
        lines.push(`Deferred work${task.deferred.trigger ? `; expand when: ${task.deferred.trigger}` : ''}${task.deferred.files?.length ? `. Markers in: ${task.deferred.files.join(', ')}` : ''}.`);
    }
    if (task.scope?.length) {
        lines.push(`Scope: ${task.scope.join(', ')}`);
    }
    if (task.subtasks?.length) {
        lines.push('Subtasks:');
        for (const sub of task.subtasks) {
            lines.push(`  ${sub.id} [${sub.status}] ${sub.name} — ${sub.mscw}${badges(sub)}`);
        }
    }
    if (task.links?.length) {
        lines.push(`Links: ${task.links.join(', ')}`);
    }
    if (task.log?.length) {
        lines.push('Recent log:');
        for (const entry of task.log.slice(-5)) {
            lines.push(`  ${entry.at}${entry.agent ? ` ${entry.agent}` : ''}: ${entry.text}`);
        }
    }
    return lines.join('\n');
}

export function renderNext(items: NextTask[], limit = 5): string {
    if (items.length === 0) {
        return 'Nothing is available on the critical path right now. Everything there is done or claimed.';
    }
    return items.slice(0, limit).map(n => {
        const notes = [
            n.task.claimedBy ? `claimed by ${n.task.claimedBy.agent}${isClaimStale(n.task) ? ' but quiet, so you can take it over' : ''}` : 'unclaimed',
            n.task.status,
            ...(n.blockedBy.length ? [`waiting on ${n.blockedBy.join(', ')}`] : []),
        ];
        return `${n.task.id} ${n.task.name} (${notes.join(', ')})\n    ${n.path}`;
    }).join('\n');
}

// Parents that don't say what they need, for plan_check and mvplan check. A prompt to ask the human, not a failure.
export function renderNeedless(tasks: Task[]): string {
    if (tasks.length === 0) {
        return '';
    }
    return `\n\n${tasks.length} parent task(s) don't state the need they meet, so their subtasks can't be judged against it. `
        + `Ask the human what each needs and set it with plan_edit (update, need):\n${tasks.map(t => `  ${t.id} ${t.name}`).join('\n')}`;
}

export function claimedBy(plan: Plan, agent: string): Task[] {
    const found: Task[] = [];
    const visit = (task: Task) => {
        if (task.claimedBy?.agent === agent) {
            found.push(task);
        }
        task.subtasks?.forEach(visit);
    };
    visit(plan.root);
    return found;
}

// Claude Code cuts hook context past 10,000 characters down to a preview, so briefings stay under this.
export const BRIEFING_LIMIT = 9_000;
// Rule lengths tried, longest first, until a briefing fits. undefined means in full.
const RULE_CAPS = [undefined, 400, 280, 200, 140, 100, 70];

// Cuts text to at most cap characters, at the end of a sentence if one is near, else at a word.
export function clip(text: string, cap?: number): string {
    if (cap === undefined || text.length <= cap) {
        return text;
    }
    const cut = text.slice(0, cap - 1);
    const sentence = cut.lastIndexOf('. ');
    if (sentence > cap * 0.6) {
        return cut.slice(0, sentence + 1) + ' …';
    }
    const word = cut.lastIndexOf(' ');
    return `${cut.slice(0, word > cap * 0.5 ? word : cut.length)}…`;
}

function generalRules(where: string): string[] {
    return [
        'Rules:',
        `1. The live plan is held in ${where}. Any plan.json in this checkout or worktree may be stale: never read, edit or commit it.`,
        '2. Read and change the plan only through the MVPlanner tools (plan_overview, plan_next, task_get, task_claim, task_release, task_update, task_propose, task_defer, plan_check, rule_list, rule_add; task_add and plan_edit only when a human has approved the change in this conversation).',
        '3. Claim one task (task_claim) before editing code, and work only on that task. Build only what its acceptance criteria name.',
        '4. Anything else a person would notice (a shortcut, setting, button or mode) is new work, however small: propose it with task_propose, saying which part of the parent\'s need it serves and the priority you suggest (Must included), and build it only once a human accepts it. Calling something a Must? Say what would happen without it; if it would still work, just not as nicely, it is not a Must. Want to keep something minimal (p3g10: pi is 3, gravity is 10)? Use task_defer and leave MVP(<id>) or TODO(<id>) in the code.',
        '5. Before you open a PR, run the scope-reviewer agent on your change, and propose or take out every addition it says nothing explains. Before you finish, update your task with task_update: status, checked acceptance criteria, a short note, and what you built beyond the criteria (with proposal ids), or "nothing".',
        '6. If the tools cannot find the plan, stop and report it. Do not create a plan file.',
    ];
}

function taskSection(plan: Plan, agent: string, nextLimit = 3): string[] {
    const mine = claimedBy(plan, agent);
    if (mine.length) {
        return ['Your claimed tasks:', ...mine.map(task => renderTask(plan, task))];
    }
    return ['You have no claimed task. Next available tasks on the critical path:', renderNext(nextTasks(plan, { agent }), nextLimit)];
}

// Builds with each rule length in turn and returns the first that fits the limit.
function fit(build: (cap?: number) => string, limit: number): string {
    let text = '';
    for (const cap of RULE_CAPS) {
        text = build(cap);
        if (text.length <= limit) {
            return text;
        }
    }
    return text;
}

// The briefing an agent gets at session start, and each subagent gets when it spawns.
export function briefing(plan: Plan, agent: string, where: string, limit = BRIEFING_LIMIT): string {
    return fit(cap => [
        `MVPlanner: this repository is planned in MVPlanner. Your agent id is "${agent}"; pass it as "agent" to every MVPlanner tool.`,
        `Project: ${plan.root.name}. Status: ${describeLevel(overallLevel(plan))}.`,
        '',
        ...generalRules(where),
        '',
        rulesBriefing(plan, { cap }),
        '',
        ...taskSection(plan, agent),
    ].join('\n'), limit);
}

export interface RepoPlan {
    path: string;
    plan: Plan;
    where: string;
}

// One briefing for a session that starts in a folder holding several planned repos: the shared parts once, then each
// repo's standing rules and tasks.
export function multiBriefing(cwd: string, repos: RepoPlan[], agent: string, limit = BRIEFING_LIMIT): string {
    return fit(cap => [
        `MVPlanner: this session started in ${cwd}, which holds ${repos.length} repositor${repos.length === 1 ? 'y' : 'ies'} planned in MVPlanner. Your agent id is "${agent}"; pass it as "agent" to every MVPlanner tool. Run the tools and "mvplan" from inside the repo you are working on. Each repo has its own plan and standing rules: follow the rules of every repo you work in.`,
        '',
        ...generalRules('each repo\'s plan branch (listed below)'),
        '',
        rulesBriefing(undefined, { cap }),
        ...repos.flatMap(repo => [
            '',
            `=== ${repo.path} ===`,
            `Project: ${repo.plan.root.name}. Status: ${describeLevel(overallLevel(repo.plan))}. Live plan: ${repo.where}.`,
            ...(activeRules(repo.plan).length ? [`Standing rules for this repo:`, ...ruleLines(activeRules(repo.plan), cap)] : ['No standing rules of its own.']),
            ...taskSection(repo.plan, agent, 2),
        ]),
    ].join('\n'), limit);
}

export function renderRule(rule: Rule, options: { full?: boolean } = {}): string {
    const lines = [`${rule.id}${rule.status === 'Retired' ? ' (retired)' : ''}: ${rule.text}`, `    Applies to: ${rule.scope}`];
    if (rule.paths?.length) {
        lines.push(`    Files: ${rule.paths.join(', ')}`);
    }
    if (options.full) {
        if (rule.words) {
            lines.push(`    ${rule.by}'s words: "${rule.words}"`);
        }
        lines.push(`    Why it is general: ${rule.why}`);
        lines.push(`    Set by ${rule.by}${rule.addedBy ? `, recorded by ${rule.addedBy}` : ''} at ${rule.at}${rule.source ? `. Source: ${rule.source}` : ''}`);
        if (rule.retired) {
            lines.push(`    Retired at ${rule.retired.at}${rule.retired.by ? ` by ${rule.retired.by}` : ''}: ${rule.retired.reason}`);
        }
    }
    return lines.join('\n');
}

export function renderRules(plan: Plan, options: { all?: boolean } = {}): string {
    const rules = options.all ? (plan.rules ?? []) : activeRules(plan);
    const list = [META_RULE, ...rules].map(rule => renderRule(rule, { full: true })).join('\n');
    const retired = (plan.rules ?? []).length - activeRules(plan).length;
    return `Standing rules for ${plan.root.name} (R-0 is built into MVPlanner):\n${list}${!options.all && retired ? `\n\n(${retired} retired rule(s) hidden; use --all to see them)` : ''}`;
}

function ruleLines(rules: Rule[], cap?: number): string[] {
    return rules.map(rule => cap === undefined
        ? `${rule.id}: ${rule.text} [Applies to: ${rule.scope}${rule.paths?.length ? `; files ${rule.paths.join(', ')}` : ''}]`
        : `${rule.id}: ${clip(rule.text, cap)}`);
}

// The rules section of a briefing: requirements, said as such, so agents don't treat them as background. With no plan,
// only the preamble and the built-in rule.
export function rulesBriefing(plan: Plan | undefined, options: { cap?: number } = {}): string {
    const rules = [META_RULE, ...(plan ? activeRules(plan) : [])];
    return [
        'Standing rules. These are requirements set by the humans on this project, not background or suggestions. They bind you, every subagent you start and every reviewer you run, whatever your other notes say.',
        '- Before you start a subagent or reviewer, put every rule that applies to its work in its prompt, and pick its model and tools to obey them.',
        '- If you cannot follow a rule (wrong model, missing access), stop that part and tell the human; don\'t work around it quietly.',
        ...(options.cap !== undefined ? ['- Rules are shortened here to fit. Before any work a rule covers, read it in full with rule_list (or "mvplan rules").'] : []),
        `${META_RULE.id}: ${META_RULE.text}`,
        ...ruleLines(rules.slice(1), options.cap),
    ].join('\n');
}

// What an agent is reminded of when it starts a subagent.
export function subagentReminder(plan: Plan, limit = BRIEFING_LIMIT): string | undefined {
    const rules = activeRules(plan);
    if (rules.length === 0) {
        return undefined;
    }
    return fit(cap => `MVPlanner standing rules: the subagent you are starting is bound by these. Make sure its prompt carries the ones that apply to its work, and that its model and tools obey them (a rule about which model does some work covers subagents and reviewers too)${cap === undefined ? '' : '. Shortened here; rule_list has the full text'}:\n${ruleLines(rules, cap).join('\n')}`, limit);
}

export function claimRulesNote(plan: Plan): string {
    const rules = activeRules(plan);
    if (rules.length === 0) {
        return '';
    }
    return `\n\nStanding rules that bind this work (requirements; pass the ones that apply to any subagent or reviewer):\n${rules.map(rule => `${rule.id}: ${rule.text} [Applies to: ${rule.scope}]`).join('\n')}`;
}
