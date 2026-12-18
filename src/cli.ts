import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import {
    PlanError, checkMarkers, checkPullRequest, claimTask, decideProposal, deferTask, getTask, migrateV1, nextTasks, newPlan, parentsWithoutNeed, requireServes,
    applyEdits, addRule, retireRule, rulesForFiles, moveTask, parsePlan, proposeTask, releaseTask, removeTask, serializePlan, taskPath, updateTask, validatePlan, MSCW, STATUSES,
} from './core/index.ts';
import type { Mscw, Plan, PullRequestInfo, Status } from './core/index.ts';
import { claimRulesNote, renderNeedless, renderNext, renderRule, renderRules, renderTask, renderTree } from './format.ts';
import { scanRepo } from './scan.ts';
import { openInBrowser, startServer } from './serve.ts';
import { writeRepoSetup } from './setup.ts';
import { doctor, renderChecks, renderSetup, setupRepo } from './onboard.ts';
import { currentSession } from './session.ts';
import { buildView } from './view.ts';
import { currentBranch, git, repoTopLevel } from './storage/git.ts';
import { FileStore, GitBranchStore, openStore } from './storage/stores.ts';

const HELP = `mvplan: work with the live MVPlanner plan

Reading
  mvplan where                      Where the live plan is held
  mvplan show [--all] [--json]      The plan as a tree (critical path by default)
  mvplan next [--agent A]           Next tasks on the critical path
  mvplan get <id>                   One task in full
  mvplan check                      Validate the plan and the MVP()/TODO() markers in this repo
  mvplan check-pr [--title T] [--branch B] [--body D] [--file F]...
                                    Fail unless the pull request names a claimed or complete task
                                    and leaves plan.json alone
                                    (reads the GitHub Actions event when the options are left out)
  mvplan view [--no-markers]        The review view as JSON, for the panel and the web UI
  mvplan serve [--port N] [--no-open]   The interactive plan page on localhost

Changing
  mvplan claim <id> --agent A       Claim a task before working on it
  mvplan release <id> --agent A [--note N]
  mvplan update <id> [--agent A] [--status S] [--mscw P] [--note N] [--done 0,1]
                     [--criterion TEXT]... [--link URL]... [--name N] [--description D]
  mvplan propose <parent-id> <name> --serves S [--mscw P] [--description D] [--criterion TEXT]...
  mvplan defer <parent-id> <name> [--mscw P] [--trigger T] [--file F]...
  mvplan accept <id> [--mscw P]     Accept a proposed task
  mvplan decline <id>               Decline a proposed task (sets it to Won't)
  mvplan move <id> <parent-id> [--position N]
  mvplan remove <id>                Delete a task and its subtasks (prefer --mscw Won't to keep a record)
  mvplan apply <file|->             Apply a JSON array of edits in one save (see plan_edit)

Standing rules (requirements every agent follows; see README)
  mvplan rules [--all] [--json]     The active rules, with R-0 built in
  mvplan rule add <text> --scope S --why W --words W --by NAME [--source S] [--path GLOB]...
                                    Record a rule a human stated: their words, who and what it binds,
                                    and why it is general rather than feedback on one piece of work
  mvplan rule retire <R-id> --reason R

Setting up
  mvplan setup [--name NAME] [--from FILE]  Set this repo up in one step: push the files that switch the plugin on
                                            to the default branch, create the plan branch (migrating a version 1
                                            plan.json with --from), keep the default branch off the plan branch,
                                            then check it all works. Safe to run again.
  mvplan init                               The same as mvplan setup
  mvplan doctor                             Check this repo and machine are set up, with the fix for anything missing
  mvplan migrate <in> [out]                 Convert a version 1 plan.json to version 2

Storage: the plan branch on the remote by default. Set MVPLANNER_BACKEND=file to use one plan.json in the main
checkout instead, and MVPLANNER_BRANCH / MVPLANNER_REMOTE / MVPLANNER_PLAN_FILE to change locations.
Agent id: --agent, or MVPLANNER_AGENT, or your user name.`;

function fail(message: string): never {
    throw new PlanError(message);
}

function asStatus(value: string | undefined): Status | undefined {
    if (value === undefined) {
        return undefined;
    }
    const match = STATUSES.find(s => s.toLowerCase() === value.toLowerCase());
    return match ?? fail(`Status must be one of: ${STATUSES.join(', ')}`);
}

function asMscw(value: string | undefined): Mscw | undefined {
    if (value === undefined) {
        return undefined;
    }
    const match = MSCW.find(m => m.toLowerCase() === value.toLowerCase() || m.toLowerCase().replace("'", '') === value.toLowerCase());
    return match ?? fail(`Priority must be one of: ${MSCW.join(', ')}`);
}

async function readPlanFile(file: string): Promise<Plan> {
    const value = JSON.parse(await fs.readFile(file, 'utf-8'));
    return value.version === 2 ? parsePlan(JSON.stringify(value)) : migrateV1(value);
}

// In a pull_request run, actions/checkout checks out GitHub's merge commit, whose first parent is the base branch.
// It needs fetch-depth: 2. Without that parent the files are unknown and only the task is checked.
async function pullRequestFiles(cwd: string): Promise<string[] | undefined> {
    const result = await git(cwd, ['diff', '--name-only', 'HEAD^1', 'HEAD']);
    return result.code === 0 ? result.stdout.split('\n').filter(Boolean) : undefined;
}

export async function main(argv: string[], cwd = process.cwd()): Promise<number> {
    const { values, positionals } = parseArgs({
        args: argv,
        allowPositionals: true,
        options: {
            agent: { type: 'string' },
            all: { type: 'boolean' },
            json: { type: 'boolean' },
            'no-markers': { type: 'boolean' },
            status: { type: 'string' },
            mscw: { type: 'string' },
            note: { type: 'string' },
            done: { type: 'string' },
            criterion: { type: 'string', multiple: true },
            link: { type: 'string', multiple: true },
            name: { type: 'string' },
            title: { type: 'string' },
            branch: { type: 'string' },
            body: { type: 'string' },
            description: { type: 'string' },
            trigger: { type: 'string' },
            serves: { type: 'string' },
            file: { type: 'string', multiple: true },
            from: { type: 'string' },
            position: { type: 'string' },
            'approved-by': { type: 'string' },
            port: { type: 'string' },
            scope: { type: 'string' },
            why: { type: 'string' },
            words: { type: 'string' },
            by: { type: 'string' },
            source: { type: 'string' },
            path: { type: 'string', multiple: true },
            reason: { type: 'string' },
            'no-open': { type: 'boolean' },
            help: { type: 'boolean', short: 'h' },
        },
    });
    const [command, ...args] = positionals;
    if (!command || values.help || command === 'help') {
        console.log(HELP);
        return 0;
    }
    const agent = values.agent ?? process.env.MVPLANNER_AGENT ?? os.userInfo().username;
    const out = (text: string) => console.log(text);

    if (command === 'migrate') {
        const [input, output] = args;
        if (!input) {
            fail('Usage: mvplan migrate <in> [out]');
        }
        const plan = await readPlanFile(input);
        if (output) {
            await fs.writeFile(output, serializePlan(plan));
            out(`Wrote ${output}`);
        } else {
            process.stdout.write(serializePlan(plan));
        }
        return 0;
    }

    const store = await openStore(cwd);

    switch (command) {
        case 'where':
            out(`The live plan is held in ${store.describe()}.`);
            return 0;
        case 'init':
        case 'setup': {
            const root = (await repoTopLevel(cwd)) ?? cwd;
            const makePlan = async () => values.from ? await readPlanFile(values.from) : newPlan(values.name ?? path.basename(root));
            if (store instanceof GitBranchStore) {
                const result = await setupRepo(cwd, { plan: makePlan, remote: store.remote, planBranch: store.branch });
                out(renderSetup(result));
                return result.ok ? 0 : 1;
            }
            if (store instanceof FileStore) {
                const exists = await fs.stat(store.file).then(() => true, () => false);
                if (!exists) {
                    await store.write(await makePlan());
                    out(`Created the live plan in ${store.describe()}.`);
                }
            }
            const changed = await writeRepoSetup(root);
            out(changed.length
                ? `Wrote ${changed.join(' and ')} so every Claude Code session here loads MVPlanner. Commit ${changed.length > 1 ? 'them' : 'it'}.`
                : 'This repo already switches MVPlanner on.');
            return 0;
        }
        case 'doctor': {
            if (!(store instanceof GitBranchStore)) {
                fail('mvplan doctor checks a plan held on a git branch; this repo keeps it in a local file.');
            }
            const checks = await doctor(cwd, { remote: store.remote, planBranch: store.branch });
            out(renderChecks(checks));
            out(checks.every(c => c.ok) ? '\nAll set.' : '\nFix the ✗ above, then run "mvplan doctor" again.');
            return checks.every(c => c.ok) ? 0 : 1;
        }
        case 'show': {
            const plan = await store.read({ fresh: true });
            out(values.json ? serializePlan(plan) : renderTree(plan, { all: values.all }));
            return 0;
        }
        case 'next': {
            const plan = await store.read({ fresh: true });
            out(renderNext(nextTasks(plan, { agent: values.agent })));
            return 0;
        }
        case 'get': {
            const plan = await store.read({ fresh: true });
            const task = getTask(plan, args[0] ?? fail('Usage: mvplan get <id>'));
            out(renderTask(plan, task, taskPath(plan, task.id)));
            return 0;
        }
        case 'view': {
            const plan = await store.read({ fresh: true });
            const markers = values['no-markers'] ? [] : await scanRepo((await repoTopLevel(cwd)) ?? cwd).catch(() => []);
            out(JSON.stringify(buildView(plan, markers)));
            return 0;
        }
        case 'serve': {
            await store.read({ fresh: true });
            const server = await startServer({ store, cwd, port: values.port ? Number.parseInt(values.port, 10) : 4747 })
                .catch(() => startServer({ store, cwd }));
            out(`The plan is at ${server.url}\nChanges you make there are saved to ${store.describe()}. Press Ctrl+C to stop.`);
            if (!values['no-open']) {
                openInBrowser(server.url);
            }
            await new Promise<void>(resolve => process.once('SIGINT', resolve).once('SIGTERM', resolve));
            await server.close();
            return 0;
        }
        case 'check': {
            const plan = await store.read({ fresh: true });
            const problems = [...validatePlan(plan)];
            const root = (await repoTopLevel(cwd)) ?? cwd;
            const markers = await scanRepo(root);
            const markerProblems = checkMarkers(plan, markers);
            problems.push(...markerProblems.map(p => p.message));
            const linked = markers.filter(m => m.id).length;
            // Missing needs are reported but don't fail the check, so CI stays green while the human fills them in.
            const needless = renderNeedless(parentsWithoutNeed(plan));
            if (problems.length) {
                out(problems.join('\n'));
                out(`\n${problems.length} problem(s); ${linked} linked marker(s) checked.${needless}`);
                return 1;
            }
            out(`Plan is valid; ${linked} linked marker(s) all point at open tasks.${needless}`);
            return 0;
        }
        case 'check-pr': {
            let pr: PullRequestInfo = { title: values.title, branch: values.branch, body: values.body, files: values.file };
            if (!pr.title && !pr.branch && !pr.body && process.env.GITHUB_EVENT_PATH) {
                const event = JSON.parse(await fs.readFile(process.env.GITHUB_EVENT_PATH, 'utf-8')) as {
                    pull_request?: { title?: string; body?: string | null; head?: { ref?: string } };
                };
                if (!event.pull_request) {
                    out('Not a pull request; nothing to check.');
                    return 0;
                }
                pr = {
                    title: event.pull_request.title,
                    branch: event.pull_request.head?.ref,
                    body: event.pull_request.body ?? undefined,
                    files: await pullRequestFiles(cwd),
                };
            }
            const prPlan = await store.read({ fresh: true });
            const { ok, message } = checkPullRequest(prPlan, pr);
            out(message);
            // Rules for the areas a PR touches are a reminder for the reviewer, not a failure.
            const governed = rulesForFiles(prPlan, pr.files ?? []);
            if (governed.length) {
                out(`\nStanding rules for the files this PR changes. Check the PR follows them:\n${governed.map(({ rule, files }) =>
                    `${renderRule(rule)}\n    Changed here: ${files.slice(0, 5).join(', ')}${files.length > 5 ? ` and ${files.length - 5} more` : ''}`).join('\n')}`);
                if (process.env.GITHUB_ACTIONS) {
                    for (const { rule } of governed) {
                        out(`::notice title=Standing rule ${rule.id}::${rule.text.replace(/\n/g, ' ')}`);
                    }
                }
            }
            return ok ? 0 : 1;
        }
        case 'claim': {
            const id = args[0] ?? fail('Usage: mvplan claim <id> --agent A');
            const branch = await currentBranch(cwd);
            const { plan, result } = await store.mutate(`${agent} claims ${id}`, p => claimTask(p, id, agent, branch, currentSession()));
            out(`Claimed.\n\n${renderTask(plan, result, taskPath(plan, id))}${claimRulesNote(plan)}`);
            return 0;
        }
        case 'release': {
            const id = args[0] ?? fail('Usage: mvplan release <id>');
            await store.mutate(`${agent} releases ${id}`, p => releaseTask(p, id, agent, values.note));
            out(`Released ${id}.`);
            return 0;
        }
        case 'update': {
            const id = args[0] ?? fail('Usage: mvplan update <id> ...');
            const { plan, result } = await store.mutate(`${agent} updates ${id}`, p => updateTask(p, id, values.agent ?? agent, {
                status: asStatus(values.status),
                mscw: asMscw(values.mscw),
                note: values.note,
                acceptanceDone: values.done?.split(',').map(n => Number.parseInt(n, 10)),
                addAcceptance: values.criterion,
                links: values.link,
                name: values.name,
                description: values.description,
            }));
            out(renderTask(plan, result, taskPath(plan, id)));
            return 0;
        }
        case 'propose':
        case 'defer': {
            const [parent, name] = args;
            if (!parent || !name) {
                fail(`Usage: mvplan ${command} <parent-id> <name>`);
            }
            const spec = { name, description: values.description, mscw: asMscw(values.mscw), acceptance: values.criterion, trigger: values.trigger, files: values.file,
                serves: command === 'propose' ? requireServes(values.serves, parent) : undefined };
            const { result } = await store.mutate(`${agent} ${command === 'defer' ? 'defers' : 'proposes'} "${name}"`, p =>
                command === 'defer' ? deferTask(p, parent, agent, spec) : proposeTask(p, parent, agent, spec));
            out(command === 'defer'
                ? `Deferred as ${result.id}. Mark the code with MVP(${result.id}) or TODO(${result.id}).`
                : `Proposed as ${result.id}, waiting for a human to accept it.`);
            return 0;
        }
        case 'accept':
        case 'decline': {
            const id = args[0] ?? fail(`Usage: mvplan ${command} <id>`);
            await store.mutate(`${command} proposal ${id}`, p => decideProposal(p, id, command === 'accept', asMscw(values.mscw)));
            out(`${command === 'accept' ? 'Accepted' : 'Declined'} ${id}.`);
            return 0;
        }
        case 'move': {
            const [id, parent] = args;
            if (!id || !parent) {
                fail('Usage: mvplan move <id> <parent-id> [--position N]');
            }
            const position = values.position === undefined ? undefined : Number.parseInt(values.position, 10);
            await store.mutate(`${agent} moves ${id} under ${parent}`, p => moveTask(p, id, parent, agent, position));
            out(`Moved ${id} under ${parent}.`);
            return 0;
        }
        case 'remove': {
            const id = args[0] ?? fail('Usage: mvplan remove <id>');
            const { result } = await store.mutate(`${agent} removes ${id}`, p => removeTask(p, id, agent));
            out(`Removed ${id} "${result.name}".`);
            return 0;
        }
        case 'apply': {
            const source = args[0] ?? fail('Usage: mvplan apply <file|->');
            const json = source === '-' ? await new Promise<string>(resolve => {
                let data = '';
                process.stdin.on('data', chunk => (data += chunk)).on('end', () => resolve(data));
            }) : await fs.readFile(source, 'utf-8');
            const edits = JSON.parse(json);
            if (!Array.isArray(edits)) {
                fail('apply expects a JSON array of edits.');
            }
            const { result } = await store.mutate(`${agent} applies ${edits.length} edit(s)`, p =>
                applyEdits(p, agent, edits, values['approved-by'] ?? agent));
            out(result.join('\n'));
            return 0;
        }
        case 'rules': {
            const plan = await store.read({ fresh: true });
            out(values.json ? JSON.stringify(values.all ? plan.rules ?? [] : (plan.rules ?? []).filter(r => r.status === 'Active'), null, 2) : renderRules(plan, { all: values.all }));
            return 0;
        }
        case 'rule': {
            const [action, first] = args;
            if (action === 'add') {
                const text = first ?? fail('Usage: mvplan rule add <text> --scope S --why W --words W --by NAME');
                const { result } = await store.mutate(`${agent} records rule "${text.slice(0, 60)}"`, p => addRule(p, agent, {
                    text, scope: values.scope ?? '', why: values.why ?? '', words: values.words ?? '', by: values.by ?? '', source: values.source, paths: values.path,
                }));
                out(`Recorded ${result.id}. Every new session and subagent is now briefed with it; tell agents already running.\n\n${renderRule(result, { full: true })}`);
                return 0;
            }
            if (action === 'retire') {
                const id = first ?? fail('Usage: mvplan rule retire <R-id> --reason R');
                const { result } = await store.mutate(`${agent} retires rule ${id}`, p => retireRule(p, id, agent, values.reason ?? ''));
                out(`Retired ${result.id}.`);
                return 0;
            }
            fail('Usage: mvplan rule add <text> ... | mvplan rule retire <R-id> --reason R');
        }
        default:
            fail(`Unknown command "${command}". Run "mvplan help".`);
    }
}

if (process.argv[1] && /cli\.(ts|js)$/.test(process.argv[1])) {
    main(process.argv.slice(2)).then(code => process.exit(code), error => {
        console.error(error instanceof PlanError ? error.message : error);
        process.exit(error instanceof PlanError ? 2 : 1);
    });
}
