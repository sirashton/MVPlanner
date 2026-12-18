import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { META_RULE, activeRules, addRule, checkPullRequest, globToRegExp, newPlan, parsePlan, proposeTask, retireRule, rulesForFiles, serializePlan, soundsLikeRule, validatePlan } from '../src/core/index.ts';
import type { NewRule } from '../src/core/index.ts';
import { briefing, claimRulesNote, renderRules } from '../src/format.ts';
import { agentId, runHook } from '../src/hook.ts';
import type { HookInput } from '../src/hook.ts';
import { main } from '../src/cli.ts';
import { FileStore } from '../src/storage/stores.ts';

const fable: NewRule = {
    text: 'All design, UX and copy, and any review of them, is done on the Fable model, including subagents',
    scope: 'Every thread, subagent and reviewer doing design, UX or copy',
    why: 'A way of working for all design and copy, not feedback on one post',
    words: 'copy and design only on Fable',
    by: 'Alex',
    paths: ['design/**', '*.svg'],
};

test('a rule needs the human\'s words, a scope and why it is general', () => {
    const plan = newPlan('Rules');
    assert.throws(() => addRule(plan, 'a', { ...fable, why: '' }), /why/);
    assert.throws(() => addRule(plan, 'a', { ...fable, words: ' ' }), /words/);
    const rule = addRule(plan, 'agent-1', fable);
    assert.equal(rule.id, 'R-1');
    assert.equal(rule.status, 'Active');
    assert.equal(rule.addedBy, 'agent-1');
    // Recording the same rule again (a replayed save) keeps the first.
    assert.equal(addRule(plan, 'agent-2', fable).id, 'R-1');
    assert.equal(plan.rules?.length, 1);
    assert.deepEqual(validatePlan(parsePlan(serializePlan(plan))), []);
});

test('retired rules keep their record and leave the briefing', () => {
    const plan = newPlan('Rules');
    addRule(plan, 'a', fable);
    assert.throws(() => retireRule(plan, 'R-1', 'a', ''), /reason/);
    assert.throws(() => retireRule(plan, 'R-0', 'a', 'no'), /built into/);
    retireRule(plan, 'R-1', 'a', 'Alex: "Sonnet is fine for copy now"');
    assert.equal(activeRules(plan).length, 0);
    assert.equal(plan.rules?.[0].retired?.reason, 'Alex: "Sonnet is fine for copy now"');
    assert.doesNotMatch(briefing(plan, 'a', 'here'), /Fable/);
    assert.match(renderRules(plan, { all: true }), /R-1 \(retired\)/);
});

test('briefings give every active rule and the built-in rule as requirements', () => {
    const plan = newPlan('Rules');
    addRule(plan, 'a', fable);
    const text = briefing(plan, 'a', 'here');
    assert.match(text, /requirements set by the humans/);
    assert.match(text, /R-0: When a human states a standing rule/);
    assert.match(text, /R-1: All design, UX and copy/);
    assert.match(text, /every subagent you start/);
    assert.match(claimRulesNote(plan), /R-1/);
    assert.equal(claimRulesNote(newPlan('None')), '');
});

test('the built-in rule keeps one-off feedback out of the rules', () => {
    assert.match(META_RULE.text, /Feedback on one piece of work/);
    assert.match(META_RULE.text, /ask the human/);
});

test('rules that govern files are matched by glob', () => {
    assert.ok(globToRegExp('design/**').test('design/BRAND.md'));
    assert.ok(globToRegExp('*.svg').test('assets/logo.svg'));
    assert.ok(!globToRegExp('src/*.ts').test('src/core/a.ts'));
    assert.ok(globToRegExp('src/**/*.ts').test('src/core/a.ts'));
    assert.ok(globToRegExp('src/**/*.ts').test('src/a.ts'));
    const plan = newPlan('Rules');
    addRule(plan, 'a', fable);
    addRule(plan, 'a', { ...fable, text: 'Another', paths: undefined });
    assert.deepEqual(rulesForFiles(plan, ['design/MOVES.md', 'src/a.ts']).map(m => [m.rule.id, m.files]), [['R-1', ['design/MOVES.md']]]);
    // Rules remind; they never fail the PR check on their own.
    proposeTask(plan, 'T-1', 'a', { name: 'x' });
    assert.equal(checkPullRequest(plan, { title: 'nothing', files: ['design/a.md'] }).ok, false);
});

test('rule-like messages are spotted, and plain requests are not', () => {
    assert.ok(soundsLikeRule('From now on, copy is only written on Fable'));
    assert.ok(soundsLikeRule('never hand a task back to me'));
    assert.ok(soundsLikeRule('Make sure every thread checks CI after a push'));
    assert.ok(!soundsLikeRule('Can you make that background blue?'));
    assert.ok(!soundsLikeRule('Fix the Safari export button'));
});

async function hookSetup() {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'mvplanner-rules-'));
    const store = new FileStore(path.join(dir, 'plan.json'));
    const plan = newPlan('Ruled');
    addRule(plan, 'a', fable);
    await store.write(plan);
    const env = { MVPLANNER_BACKEND: 'file', MVPLANNER_STRICTNESS: 'enforce', CLAUDE_PLUGIN_DATA: path.join(dir, 'data') };
    const base: HookInput = { session_id: 'rules12345', cwd: dir };
    return { dir, store, env, run: (event: string, extra: HookInput = {}) => runHook(event, { ...base, ...extra }, env) };
}

type Context = { hookSpecificOutput: { additionalContext: string; permissionDecision?: string } };

test('starting a subagent reminds the agent of the rules, without blocking it', async () => {
    const { run } = await hookSetup();
    const output = await run('PreToolUse', { tool_name: 'Agent', tool_input: { prompt: 'write a caption' } }) as Context;
    assert.match(output.hookSpecificOutput.additionalContext, /R-1: All design/);
    assert.equal(output.hookSpecificOutput.permissionDecision, undefined);
    const sub = await run('SubagentStart', { agent_id: 'sub1234567' }) as Context;
    assert.match(sub.hookSpecificOutput.additionalContext, /R-1: All design/);
});

test('a message that sounds like a rule prompts the agent to record it', async () => {
    const { run } = await hookSetup();
    const output = await run('UserPromptSubmit', { prompt: 'From now on always check CI after pushing' }) as Context;
    assert.match(output.hookSpecificOutput.additionalContext, /may set a standing rule/);
    assert.match(output.hookSpecificOutput.additionalContext, /1 rule\(s\) are active/);
    assert.equal(await run('UserPromptSubmit', { prompt: 'make the header pink' }), undefined);
});

test('a session that starts in a folder holding repos is briefed for each planned repo', async () => {
    const { dir, env } = await hookSetup();
    const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'mvplanner-parent-'));
    const child = path.join(parent, 'app');
    await fs.mkdir(path.join(child, '.git'), { recursive: true });
    await fs.copyFile(path.join(dir, 'plan.json'), path.join(child, 'plan.json'));
    const output = await runHook('SessionStart', { session_id: 'parent1234', cwd: parent }, env) as Context;
    assert.match(output.hookSpecificOutput.additionalContext, /\/app ===/);
    assert.match(output.hookSpecificOutput.additionalContext, /R-1: All design/);
    assert.match(output.hookSpecificOutput.additionalContext, new RegExp(agentId({ session_id: 'parent1234' })));
});

test('the CLI records, lists and retires rules', async () => {
    const { dir } = await hookSetup();
    const old = { ...process.env };
    process.env.MVPLANNER_BACKEND = 'file';
    process.env.MVPLANNER_PLAN_FILE = path.join(dir, 'plan.json');
    const logs: string[] = [];
    const log = console.log;
    console.log = (text: string) => logs.push(text);
    try {
        assert.equal(await main(['rule', 'add', 'Check CI after every push', '--scope', 'Every thread', '--why', 'Applies to all PRs', '--words', 'check CI after every push', '--by', 'Alex', '--agent', 'cli'], dir), 0);
        assert.match(logs.join('\n'), /Recorded R-2/);
        assert.equal(await main(['rule', 'retire', 'R-2', '--reason', 'replaced'], dir), 0);
        logs.length = 0;
        assert.equal(await main(['rules'], dir), 0);
        assert.match(logs.join('\n'), /R-1:/);
        assert.doesNotMatch(logs.join('\n'), /R-2:/);
        await assert.rejects(main(['rule', 'add', 'No why', '--scope', 's', '--words', 'w', '--by', 'Alex'], dir), /why/);
    } finally {
        console.log = log;
        process.env = old;
    }
});

test('briefings stay under the hook context limit however many rules there are', async () => {
    const { multiBriefing, BRIEFING_LIMIT, subagentReminder, clip } = await import('../src/format.ts');
    const plan = newPlan('Many');
    for (let i = 0; i < 60; i++) {
        addRule(plan, 'a', { ...fable, text: `Rule ${i}. ${'Every word a fan reads is written on Fable, including subagents. '.repeat(8)}` });
    }
    const one = briefing(plan, 'a', 'here');
    assert.ok(one.length <= BRIEFING_LIMIT, `single briefing is ${one.length}`);
    assert.match(one, /R-60: Rule 59\./);
    assert.match(one, /read it in full with rule_list/);
    const many = multiBriefing('/w', [{ path: '/w/a', plan, where: 'x' }, { path: '/w/b', plan: newPlan('Plain'), where: 'y' }], 'a');
    assert.ok(many.length <= BRIEFING_LIMIT, `multi briefing is ${many.length}`);
    assert.equal(many.match(/^R-0:/gm)?.length, 1);
    assert.match(many, /=== \/w\/b ===/);
    assert.ok(subagentReminder(plan)!.length <= BRIEFING_LIMIT);
    // A short rule set is given in full.
    const small = newPlan('Few');
    addRule(small, 'a', fable);
    assert.match(briefing(small, 'a', 'here'), /Applies to: Every thread, subagent and reviewer/);
    assert.equal(clip('One. Two three four five six.', 12), 'One. Two…');
    assert.equal(clip('A whole first sentence here. And more words after it.', 40), 'A whole first sentence here. …');
});

test('the built-in rule says a rule binds whoever writes it first', () => {
    assert.match(META_RULE.text, /binds whoever writes it or passes it on first/);
    assert.match(META_RULE.text, /check your own last messages/);
});
