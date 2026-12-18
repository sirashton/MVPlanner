// A message to a person that says something is fixed, done or working must say what was checked, or say plainly
// that it wasn't. A written rule to that effect was broken within the hour by the session that wrote it, so the
// hook refuses the message instead of trusting the agent to remember.

// Tools that put a message in front of a person. MVPLANNER_MESSAGE_TOOLS replaces the pattern.
export const DEFAULT_MESSAGE_TOOLS = 'post_message$';

// Words that tell a person an outcome has happened.
const CLAIM = new RegExp('\\b(' + [
    'fixed', 'done', 'sorted', 'resolved', 'solved', 'verified', 'confirmed', 'checked', 'stopped',
    '(?:it|that|this|which|all|everything) works', 'works now', 'now works', 'working now', '(?:is|are|now|back) working',
    'up and running', '(?:is|are|now|went|gone) live', '(?:switched|turned) (?:it |them |that )?(?:on|off)',
    '(?:tests?|checks?|ci|builds?) (?:all |now )?pass(?:es|ed)?', 'passes', 'passing', '(?:has|have|all) passed',
    'deployed', 'shipped', 'merged', 'finished', 'completed',
].join('|') + ')\\b(?!-)', 'gi');

// Words before a claim, in the same sentence, that make it something not yet true: "not fixed", "once that's done",
// "can't be merged until", "what's left to be done".
const NOT_YET = /(?:\bnot|n't|\bno|\bnothing|\bnever|\buntil|\bonce|\bwhen|\bif|\bbefore|\bafter|\bwill|\bwon't|\bto be|\bto get|\bcan|\bcould|\bshould|\bmust|\bwant|\bneeds?)\b[^.!?\n]*$/i;

// "Checked: opened the page…", "Checked by the reels thread: …", "**Checked:** …": the word opening a line or a
// sentence, a colon, then what was looked at.
const CHECKED_LINE = /(?:^|[\n.!?]\s*|[*_-]\s*)[*_]*checked\b[^\n:]{0,60}:[*_\s]*\S[^\n]{7,}/i;
// "Not checked", "not checked yet", "hasn't been verified", "unverified".
const NOT_CHECKED = /(?:\bnot|n't|\bnever)\s+(?:yet\s+|been\s+)*(?:checked|verified|tested)\b|\bun(?:checked|verified|tested)\b/i;

export function messageToolPattern(env: NodeJS.ProcessEnv): RegExp {
    try {
        return new RegExp(env.MVPLANNER_MESSAGE_TOOLS?.trim() || DEFAULT_MESSAGE_TOOLS);
    } catch {
        return new RegExp(DEFAULT_MESSAGE_TOOLS);
    }
}

// The text of a message tool's input, whatever the tool calls it.
export function messageText(input: Record<string, unknown> | undefined): string {
    const tool = input ?? {};
    return [tool.text, tool.message, tool.body, tool.content].filter((p): p is string => typeof p === 'string').join('\n');
}

// The word that makes the message a claim, when nothing in it says how the claim is known. A question, or a
// sentence saying the thing hasn't happened yet, is not a claim.
export function unbackedClaim(text: string): string | undefined {
    if (CHECKED_LINE.test(text) || NOT_CHECKED.test(text)) {
        return undefined;
    }
    for (const claim of text.matchAll(CLAIM)) {
        const at = claim.index ?? 0;
        const sentenceStart = Math.max(text.lastIndexOf('.', at), text.lastIndexOf('!', at), text.lastIndexOf('?', at), text.lastIndexOf('\n', at)) + 1;
        const rest = text.slice(at);
        const sentenceEnd = rest.search(/[.!?\n]/);
        const question = sentenceEnd >= 0 && rest[sentenceEnd] === '?';
        if (!question && !NOT_YET.test(text.slice(sentenceStart, at))) {
            return claim[1];
        }
    }
    return undefined;
}

export function evidenceReminder(word: string): string {
    return `This message tells a person something is "${word}" but doesn't say how you know. `
        + 'Add a line that starts "Checked:" and says what you looked at on the real thing (the page, the number, the command and its output), '
        + 'or say plainly that it is "not checked yet" and who is checking. '
        + 'If another agent told you, name it and say what it checked. '
        + 'Report what you did as the action ("I told four threads"), not as its result ("it\'s switched off"). '
        + 'Don\'t write a "Checked:" line for something you didn\'t look at: check it first, or say it isn\'t checked.';
}
