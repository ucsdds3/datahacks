/**
 * The email being written on the Email page, kept while the console is open so
 * the Testing page can send a test copy of it and coming back to the Email
 * page doesn't lose it. In memory only: a reload starts blank, as before.
 */
export type BlastDraft = { subject: string; body: string };

export const BLANK_BLAST: BlastDraft = { subject: "", body: "Hi {{first_name}},\n\n\n\nThe DataHacks team\ninfo@ds3.club" };

const drafts = new Map<string, BlastDraft>();

export const loadBlastDraft = (eventId: string): BlastDraft => drafts.get(eventId) ?? BLANK_BLAST;
export const saveBlastDraft = (eventId: string, draft: BlastDraft) => { drafts.set(eventId, draft); };
/** For tests. */
export const clearBlastDrafts = () => drafts.clear();
