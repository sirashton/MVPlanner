import { PlanError } from './plan.ts';
import { RULE_STATUSES } from './types.ts';
import type { Plan, Rule } from './types.ts';

// Standing rules: how the humans on a project want every agent to work. They are kept in the live plan, so every
// session, worktree and project that reaches the plan gets the same rules, and they are given to agents as
// requirements in every briefing.

// Shipped with MVPlanner and in force in every project: how a rule gets recorded in the first place.
export const META_RULE: Rule = {
    id: 'R-0',
    text: 'When a human states a standing rule (a way of working, a setup or tooling choice, or a general principle for how work is done), '
        + 'record it straight away with rule_add (or "mvplan rule add"): quote their words, say who and what it binds, and why it is general. '
        + 'Then tell any agents already running, and check work in progress against it. '
        + 'A rule binds whoever writes it or passes it on first: name yourself in who it binds, and check your own last messages to the human against it in the same turn. '
        + 'Feedback on one piece of work ("make this background blue") is not a rule: apply it there and keep it local, unless the human says it should apply generally or the same feedback keeps coming back. '
        + 'When you cannot tell, ask the human whether it should be a rule. '
        + 'Rules are requirements, not background: never keep one only in your notes or memory. If you cannot follow a rule, stop that part and tell the human.',
    scope: 'Every agent, in every project that uses MVPlanner',
    why: 'Built into MVPlanner, so rules a human sets reach every agent instead of one session',
    words: '',
    by: 'MVPlanner',
    at: '2026-12-18T00:00:00.000Z',
    status: 'Active',
};

const now = () => new Date().toISOString();

export interface NewRule {
    text: string;
    scope: string;
    why: string;
    words: string;
    by: string;
    source?: string;
    paths?: string[];
}

export function activeRules(plan: Plan): Rule[] {
    return (plan.rules ?? []).filter(rule => rule.status === 'Active');
}

export function getRule(plan: Plan, id: string): Rule {
    const rule = (plan.rules ?? []).find(r => r.id === id);
    if (!rule) {
        throw new PlanError(id === META_RULE.id ? `${id} is built into MVPlanner and can't be changed.` : `No rule with id ${id}`);
    }
    return rule;
}

// Records a rule a human stated. No acceptance step: the human's quoted words are the approval.
export function addRule(plan: Plan, agent: string | undefined, spec: NewRule): Rule {
    const missing = (['text', 'scope', 'why', 'words', 'by'] as const).filter(key => !spec[key]?.trim());
    if (missing.length) {
        throw new PlanError(`A rule needs ${missing.join(', ')}. `
            + 'Quote the human\'s own words, say who and what it binds, and why it is a general way of working rather than feedback on one piece of work. '
            + 'If you can\'t say why it is general, it probably isn\'t a rule: apply it where it was given, or ask the human.');
    }
    const duplicate = activeRules(plan).find(rule => rule.text.trim().toLowerCase() === spec.text.trim().toLowerCase());
    if (duplicate) {
        // A replayed save, or the same rule recorded twice: keep the first.
        return duplicate;
    }
    plan.nextRuleId ??= 1;
    const rule: Rule = {
        id: `R-${plan.nextRuleId++}`,
        text: spec.text.trim(),
        scope: spec.scope.trim(),
        why: spec.why.trim(),
        words: spec.words.trim(),
        by: spec.by.trim(),
        ...(spec.source?.trim() ? { source: spec.source.trim() } : {}),
        ...(agent ? { addedBy: agent } : {}),
        at: now(),
        status: 'Active',
        ...(spec.paths?.length ? { paths: spec.paths } : {}),
    };
    plan.rules = [...(plan.rules ?? []), rule];
    return rule;
}

export function retireRule(plan: Plan, id: string, agent: string | undefined, reason: string): Rule {
    if (!reason?.trim()) {
        throw new PlanError(`Retiring ${id} needs a reason, such as the human's words withdrawing it, or the rule that replaces it.`);
    }
    const rule = getRule(plan, id);
    if (rule.status !== 'Retired') {
        rule.status = 'Retired';
        rule.retired = { at: now(), ...(agent ? { by: agent } : {}), reason: reason.trim() };
    }
    return rule;
}

export function validateRules(plan: Partial<Plan>): string[] {
    if (plan.rules === undefined) {
        return [];
    }
    if (!Array.isArray(plan.rules)) {
        return ['"rules" must be an array.'];
    }
    const errors: string[] = [];
    const seen = new Set<string>();
    for (const rule of plan.rules) {
        const where = `Rule ${rule?.id ?? '?'}`;
        if (typeof rule?.id !== 'string' || !/^R-\d+$/.test(rule.id)) {
            errors.push(`${where}: id must look like "R-3".`);
        } else if (seen.has(rule.id)) {
            errors.push(`${where}: duplicate id.`);
        } else {
            seen.add(rule.id);
        }
        if (typeof rule?.text !== 'string' || !rule.text) {
            errors.push(`${where}: text is required.`);
        }
        if (!RULE_STATUSES.includes(rule?.status)) {
            errors.push(`${where}: status must be one of ${RULE_STATUSES.join(', ')}.`);
        }
    }
    return errors;
}

// Globs: ** crosses folders, * and ? stay within one. A pattern with no slash matches the file name anywhere.
export function globToRegExp(glob: string): RegExp {
    let pattern = glob.includes('/') ? glob.replace(/^\.?\//, '') : `**/${glob}`;
    let out = '';
    for (let i = 0; i < pattern.length; i++) {
        const c = pattern[i];
        if (c === '*' && pattern[i + 1] === '*') {
            const slash = pattern[i + 2] === '/';
            out += slash ? '(?:.*/)?' : '.*';
            i += slash ? 2 : 1;
        } else if (c === '*') {
            out += '[^/]*';
        } else if (c === '?') {
            out += '[^/]';
        } else {
            out += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
        }
    }
    pattern = out;
    return new RegExp(`^${pattern}(?:/.*)?$`);
}

// Active rules that govern any of the given files.
export function rulesForFiles(plan: Plan, files: string[]): { rule: Rule; files: string[] }[] {
    return activeRules(plan).flatMap(rule => {
        const patterns = (rule.paths ?? []).map(globToRegExp);
        const hits = files.filter(file => patterns.some(p => p.test(file)));
        return hits.length ? [{ rule, files: hits }] : [];
    });
}

// Phrases that usually mean the human is setting a way of working rather than asking for one change.
const RULE_LIKE = /\b(always|never|from now on|going forward|in future|every time|each time|any time|whenever|standing rule|as a rule|the rule is|make sure (?:you|we|they|every)|don'?t ever|do not ever|stop (?:doing|using|asking)|I (?:want|need) (?:you|every|all|threads?|agents?) to (?:always|never)|all (?:threads|agents|subagents|design|copy)|every (?:thread|agent|subagent|post|PR))\b/i;

export function soundsLikeRule(prompt: string): boolean {
    return RULE_LIKE.test(prompt);
}
