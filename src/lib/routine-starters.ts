/** Draft-only starters: the routine runner receives recent seat context, not arbitrary
 * inboxes, project trackers or external services. No recipe creates or executes a row. */
export type RoutineDraft = {
  name: string;
  description: string;
  schedule: string;
  agentId: string;
};

const context = "Use only the recent conversation context actually available to you. It may be incomplete. Say when evidence is missing. Do not invent facts or dates, or claim to have inspected external systems. Return a text note for me; do not send it elsewhere or take actions.";

export const ROUTINE_STARTERS = [
  {
    id: "priorities",
    name: "Daily priorities",
    description: "Prepare a short plan for today: up to three priorities grounded in known commitments, blockers that need my attention, and the next useful step I could take. Distinguish suggestions from confirmed deadlines. " + context,
    schedule: "Weekdays at 9:00 AM",
    preview: "A short agenda of priorities, blockers and useful next steps.",
  },
  {
    id: "decisions",
    name: "Weekly decision brief",
    description: "Summarize decisions explicitly recorded in the recent thread. List what remains undecided, the options or evidence actually available, and questions I should resolve. Do not imply this covers the whole week. " + context,
    schedule: "Every Monday at 9:00 AM",
    preview: "Separate recorded decisions from questions that still need an answer.",
  },
  {
    id: "handoff",
    name: "Weekly handoff",
    description: "Draft a handoff based on the recent thread. Use headings: Confirmed completed, In progress, Blockers, and Next steps. Include owners or dates only when present in the evidence. State if the thread does not establish what happened across the whole week. " + context,
    schedule: "Every Friday at 4:00 PM",
    preview: "A handoff note that separates confirmed progress from open work.",
  },
] as const;

export type RoutineStarterId = typeof ROUTINE_STARTERS[number]["id"];

/** Require a fresh, explicit confirmation before replacing an authored draft. The
 * caller must confirm for the exact draft and starter currently visible. */
export function hasCustomRoutineDraft(draft: RoutineDraft): boolean {
  // Even a schedule-only change (including an Always-on preset) is authored work.
  return Boolean(draft.name || draft.description || draft.schedule !== "Every day at 8:00 AM");
}

export function routineDraftIdentity(draft: RoutineDraft, starter: RoutineStarterId): string {
  return JSON.stringify([draft.agentId, draft.name, draft.description, draft.schedule, starter]);
}

export function applyRoutineStarter(draft: RoutineDraft, starter: RoutineStarterId): RoutineDraft {
  const selected = ROUTINE_STARTERS.find(item => item.id === starter);
  if (!selected) return draft;
  return { ...draft, name: selected.name, description: selected.description, schedule: selected.schedule };
}
