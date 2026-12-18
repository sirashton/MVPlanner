// Shapes of an MVPlanner plan file (schema version 2). plan.schema.json mirrors these.

export const STATUSES = ['Not Started', 'In Progress', 'Complete', 'Blocked'] as const;
export type Status = (typeof STATUSES)[number];

export const MSCW = ['Must', 'Should', 'Could', "Won't"] as const;
export type Mscw = (typeof MSCW)[number];

// "Can't" means there is nothing left to do at any level.
export const DO_MORE_ORDER = ['Must', 'Should', 'Could', "Won't", "Can't"] as const;
export type DoMore = (typeof DO_MORE_ORDER)[number];

export interface Claim {
    agent: string;
    branch?: string;
    at: string;
    // A claude.ai link to the session that holds the claim, or a local session id.
    session?: string;
}

export interface AcceptanceCriterion {
    text: string;
    done: boolean;
}

export interface LogEntry {
    at: string;
    agent?: string;
    text: string;
}

export interface Deferral {
    // What would justify doing more than the minimal version.
    trigger?: string;
    // Files that carry a MVP(id) or TODO(id) marker for this task.
    files?: string[];
}

export interface Task {
    id: string;
    name: string;
    description?: string;
    // The need or outcome this task meets, like a user story. Its subtasks are what that need takes.
    need?: string;
    status: Status;
    mscw: Mscw;
    acceptance?: AcceptanceCriterion[];
    claimedBy?: Claim;
    scope?: string[];
    // Task ids in this plan ("T-12") or another repo's plan ("owner/repo#T-12").
    dependsOn?: string[];
    deferred?: Deferral;
    proposed?: boolean;
    // On a proposal: the part of the parent's need it serves, so the human can judge whether the parent needs it.
    serves?: string;
    // On a proposal: why a parent should be raised (to Must, say) or its need changed. It reaches the human straight away.
    raiseParent?: string;
    links?: string[];
    log?: LogEntry[];
    subtasks?: Task[];
}

export const RULE_STATUSES = ['Active', 'Retired'] as const;
export type RuleStatus = (typeof RULE_STATUSES)[number];

// A standing rule a human set: a requirement on how every agent works, not a note. Specific feedback on one piece of
// work is not a rule; a rule says why it is general.
export interface Rule {
    id: string;
    // The requirement, as an instruction to agents.
    text: string;
    // Who and what it binds: sessions, subagents, reviewers, kinds of work.
    scope: string;
    // Why this is a way of working rather than feedback on one piece of work.
    why: string;
    // The human's own words, quoted.
    words: string;
    // The human who set it.
    by: string;
    // Where they said it, such as a link to the conversation.
    source?: string;
    // The agent that recorded it.
    addedBy?: string;
    at: string;
    status: RuleStatus;
    // Globs of files the rule governs, so a pull request touching them is reminded of it.
    paths?: string[];
    retired?: { at: string; by?: string; reason: string };
}

export interface Plan {
    $schema?: string;
    version: 2;
    // Bumped on every write so concurrent writers can detect each other.
    revision: number;
    nextId: number;
    root: Task;
    rules?: Rule[];
    nextRuleId?: number;
}
