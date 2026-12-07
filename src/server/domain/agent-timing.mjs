import {DEADLINE_ZONES} from './claim.mjs';

const DAY_MS = 24 * 60 * 60 * 1000;
const LEAD_DAYS = 3;

export function timedReviewWindow(now) {
  return {
    earliestDate: new Date(now - DAY_MS).toISOString().slice(0, 10),
    latestDate: new Date(now + (LEAD_DAYS + 1) * DAY_MS).toISOString().slice(0, 10),
    replyCutoff: new Date(now - LEAD_DAYS * DAY_MS).toISOString(),
  };
}

export function deadlineIsNear(deadline, zone, now) {
  if (!deadline) return false;
  const timeZone = DEADLINE_ZONES.includes(zone) ? zone : 'Asia/Seoul';
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(now);
  const daysLeft = (Date.parse(deadline) - Date.parse(today)) / DAY_MS;
  return daysLeft >= 0 && daysLeft <= LEAD_DAYS;
}

// Drafts are newest first and only the latest version can be marked sent.
export function latestSentDraft(drafts) {
  return drafts.find(draft => draft.submittedAt);
}
