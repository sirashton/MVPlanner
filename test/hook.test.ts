// Test fixtures below contain deliberate markers. mvplan:ignore-file
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { claimTask, newPlan, proposeTask, updateTask } from '../src/core/index.ts';
import { agentId, runHook } from '../src/hook.ts';
import type { HookInput } from '../src/hook.ts';
import { FileStore } from '../src/storage/stores.ts';

async function setup(strictness = 'warn') {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mvplanner-hook-'));
    const store = new FileStore(path.join(dir, 'plan.json'));
    const plan = newPlan('Hooked');
    proposeTask(plan, 'T-1', undefined, { name: 'Work', mscw: 'Must' });
    delete plan.root.subtasks![0].proposed;
    await store.write(plan);
    const env = { MVPLANNER_BACKEND: 'file', MVPLANNER_STRICTNESS: strictness, CLAUDE_PLUGIN_DATA: path.join(dir, 'data') };
    const base: HookInput = { session_id: 'abcdef1234', cwd: dir };
    const run = (event: string, extra: HookInput = {}) => runHook(event, { ...base, ...extra }, env);
    return { dir, store, run, agent: agentId(base) };
}

const edit = (file: string, newString: string): HookInput => ({ tool_name: 'Edit', tool_input: { file_path: file, old_string: 'a', new_string: newString } });

test('session start briefs the agent with its id and the rules', async () => {
    const { run, agent } = await setup();
    const output = await run('SessionStart') as { hookSpecificOutput: { additionalContext: string } };
    const context = output.hookSpecificOutput.additionalContext;
    assert.match(context, new RegExp(`agent id is "${agent}"`));
    assert.match(context, /never read, edit or commit it/);
    assert.match(context, /T-2 Work/);
});

test('hooks stay silent in a repo without a plan', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mvplanner-none-'));
    assert.equal(await runHook('SessionStart', { cwd: dir }, { MVPLANNER_BACKEND: 'file' }), undefined);
    assert.equal(await runHook('PreToolUse', { cwd: dir, ...edit(path.join(dir, 'a.ts'), 'x') }, { MVPLANNER_BACKEND: 'file' }), undefined);
});

test('direct edits to plan.json are always denied', async () => {
    const { run, dir } = await setup();
    const output = await run('PreToolUse', edit(path.join(dir, 'Plan.JSON'), '{}')) as { hookSpecificOutput: { permissionDecision: string } };
    assert.equal(output.hookSpecificOutput.permissionDecision, 'deny');
});

test('editing without a claim warns, or denies in enforce mode', async () => {
    const warn = await setup('warn');
    const warned = await warn.run('PreToolUse', edit(path.join(warn.dir, 'a.ts'), 'x')) as { hookSpecificOutput: Record<string, string> };
    assert.equal(warned.hookSpecificOutput.permissionDecision, undefined);
    assert.match(warned.hookSpecificOutput.additionalContext, /no MVPlanner task claimed/);

    const enforce = await setup('enforce');
    const denied = await enforce.run('PreToolUse', edit(path.join(enforce.dir, 'a.ts'), 'x')) as { hookSpecificOutput: Record<string, string> };
    assert.equal(denied.hookSpecificOutput.permissionDecision, 'deny');

    await enforce.store.mutate('claim', p => claimTask(p, 'T-2', enforce.agent));
    assert.equal(await enforce.run('PreToolUse', edit(path.join(enforce.dir, 'a.ts'), 'x')), undefined);
});

test('a new plan blocks edits without a claim when no strictness is set', async () => {
    const { dir, agent } = await setup();
    const env = { MVPLANNER_BACKEND: 'file', CLAUDE_PLUGIN_DATA: path.join(dir, 'data') };
    const denied = await runHook('PreToolUse', { session_id: 'abcdef1234', cwd: dir, ...edit(path.join(dir, 'a.ts'), 'x') }, env) as { hookSpecificOutput: Record<string, string> };
    assert.equal(denied.hookSpecificOutput.permissionDecision, 'deny');
    assert.match(denied.hookSpecificOutput.permissionDecisionReason, new RegExp(`agent id is "${agent}"`));
});

test('off disables every hook', async () => {
    const { run, dir } = await setup('off');
    assert.equal(await run('PreToolUse', edit(path.join(dir, 'plan.json'), '{}')), undefined);
});

test('markers written without a real task are sent back', async () => {
    const { run, dir } = await setup();
    const output = await run('PostToolUse', edit(path.join(dir, 'a.ts'), '// TODO tidy\n// MVP(T-2): fixed list\n// TODO(T-9): later')) as { decision: string; reason: string };
    assert.equal(output.decision, 'block');
    assert.match(output.reason, /TODO without a task id/);
    assert.match(output.reason, /T-9\) names a task that is not in the plan/);
    assert.doesNotMatch(output.reason, /T-2/);
});

test('stop nudges once when edits were made without recording progress', async () => {
    const { run, dir, store, agent } = await setup();
    await store.mutate('claim', p => claimTask(p, 'T-2', agent));
    assert.equal(await run('Stop'), undefined, 'no edits, no nudge');

    await new Promise(r => setTimeout(r, 5));
    await run('PostToolUse', edit(path.join(dir, 'a.ts'), 'code'));
    const nudge = await run('Stop') as { decision: string; reason: string };
    assert.equal(nudge.decision, 'block');
    assert.match(nudge.reason, /task_update for your task T-2/);
    assert.equal(await run('Stop'), undefined, 'only one nudge per batch of edits');

    await run('PostToolUse', edit(path.join(dir, 'a.ts'), 'more code'));
    await new Promise(r => setTimeout(r, 5));
    await store.mutate('update', p => updateTask(p, 'T-2', agent, { note: 'did the thing' }));
    assert.equal(await run('Stop'), undefined, 'progress recorded after the edits');
});

test('a session started inside another one gets its own agent id', async () => {
    const { resolveAgentId } = await import('../src/hook.ts');
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mvplanner-owner-'));
    const input: HookInput = { session_id: 'abcdef1234' };
    // The test runner is alive, so it stands in for the outer session; pid 2147483646 is a process that has ended.
    assert.equal(await resolveAgentId(input, dir, process.pid), 'claude-abcdef12');
    assert.equal(await resolveAgentId(input, dir, process.pid), 'claude-abcdef12');
    assert.equal(await resolveAgentId(input, dir, 4242), 'claude-abcdef12-p4242');
    assert.equal(await resolveAgentId({ ...input, agent_id: 'sub1234567' }, dir, 4242), 'claude-abcdef12-sub12345-p4242');
    // A resumed session runs in a new process after the old one has gone, and keeps its id.
    const resumed = await fs.mkdtemp(path.join(os.tmpdir(), 'mvplanner-owner-'));
    assert.equal(await resolveAgentId(input, resumed, 2147483646), 'claude-abcdef12');
    assert.equal(await resolveAgentId(input, resumed, process.pid), 'claude-abcdef12');
});

const post = (text: string, tool = 'mcp__hearthbot__post_message'): HookInput => ({ tool_name: tool, tool_input: { text } });
type Decision = { hookSpecificOutput: { permissionDecision?: string; permissionDecisionReason?: string; additionalContext?: string } };

test('a message that says fixed without saying what was checked is refused', async () => {
    const { run } = await setup('enforce');
    const denied = await run('PreToolUse', post('The NZ filter is fixed, and the emails have stopped.')) as Decision;
    assert.equal(denied.hookSpecificOutput.permissionDecision, 'deny');
    assert.match(denied.hookSpecificOutput.permissionDecisionReason!, /"fixed"[\s\S]*Checked:/);
    for (const text of ['All done.', 'The site is live.', "That's switched off now.", 'The PR is merged and it works.', 'Every check passes.']) {
        assert.equal((await run('PreToolUse', post(text)) as Decision).hookSpecificOutput.permissionDecision, 'deny', text);
    }
});

test('a message that says how it knows, or that it does not, goes through', async () => {
    const { run } = await setup('enforce');
    const fine = [
        'The NZ filter is fixed.\n\nChecked: opened the published page, clicked the toggle, 82 views without NZ and 87 with.',
        'The reel is live. **Checked by the reels thread:** it fetched /api/match/144/reel.mp4 and read the first frame.',
        "I've told four threads to stop assigning you. Whether the emails have stopped is not checked yet.",
        "The thread says it's fixed, but that hasn't been verified.",
        "I'm working on the live site now and will report back.",
        "I don't know the cause yet. The rules thread is finding out.",
    ];
    for (const text of fine) {
        assert.equal(await run('PreToolUse', post(text)), undefined, text);
    }
    // Questions and things that haven't happened yet are not claims.
    const notClaims = [
        "What's left to be done: the header.", "I haven't done the header yet.", 'Nothing is fixed yet.',
        "This can't be merged until CI is green.", 'Is the PR merged?', "Once that's done I'll report back.",
        'Which do you want done first?', 'How it is built: three parts.', 'Complete the form to carry on.', 'It uses a fixed-width font.',
    ];
    for (const text of notClaims) {
        assert.equal(await run('PreToolUse', post(text)), undefined, text);
    }
    // Saying "checked" in passing is not a Checked line.
    for (const text of ['I checked with the reels thread and here is the plan: ship it. All done.', 'Tests pass.', "It's up and running.", "I've turned it off."]) {
        assert.equal((await run('PreToolUse', post(text)) as Decision).hookSpecificOutput.permissionDecision, 'deny', text);
    }
    // A "Checked:" with nothing after it says nothing.
    assert.equal((await run('PreToolUse', post('Fixed.\nChecked: yes')) as Decision).hookSpecificOutput.permissionDecision, 'deny');
});

test('the message gate warns in warn mode, leaves other tools alone and takes its own tool pattern', async () => {
    const warn = await setup('warn');
    const warned = await warn.run('PreToolUse', post('All fixed.')) as Decision;
    assert.equal(warned.hookSpecificOutput.permissionDecision, undefined);
    assert.match(warned.hookSpecificOutput.additionalContext!, /Checked:/);

    const { dir, run } = await setup('enforce');
    assert.equal(await run('PreToolUse', post('All fixed.', 'mcp__memory__memory_write')), undefined);
    assert.equal(await run('PreToolUse', post('All fixed.', 'mcp__hearthbot__message_coordinator')), undefined);
    const env = { MVPLANNER_BACKEND: 'file', MVPLANNER_STRICTNESS: 'enforce', MVPLANNER_MESSAGE_TOOLS: 'slack_send|post_message$' };
    const slack = await runHook('PreToolUse', { cwd: dir, tool_name: 'mcp__slack__slack_send', tool_input: { message: 'Deployed.' } }, env) as Decision;
    assert.equal(slack.hookSpecificOutput.permissionDecision, 'deny');
});

test('the message gate stays out of folders with no plan, and works one level above a planned repo', async () => {
    const none = await fs.mkdtemp(path.join(os.tmpdir(), 'mvplanner-none-'));
    assert.equal(await runHook('PreToolUse', { cwd: none, ...post('All fixed.') }, { MVPLANNER_BACKEND: 'file', MVPLANNER_STRICTNESS: 'enforce' }), undefined);

    // Cloud sessions start in the folder that holds the repos.
    const above = await fs.mkdtemp(path.join(os.tmpdir(), 'mvplanner-above-'));
    const repo = path.join(above, 'site');
    await fs.mkdir(path.join(repo, '.git'), { recursive: true });
    await new FileStore(path.join(repo, 'plan.json')).write(newPlan('Site'));
    const denied = await runHook('PreToolUse', { cwd: above, ...post('All fixed.') }, { MVPLANNER_BACKEND: 'file', MVPLANNER_STRICTNESS: 'enforce' }) as Decision;
    assert.equal(denied.hookSpecificOutput.permissionDecision, 'deny');
});
