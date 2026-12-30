import type { DatabaseSync } from "node:sqlite";
import { type StarEntry, starEntry } from "./star-audit";

// Model each receipt as a movement from one member to another. A null
// endpoint means stars entered or left circulation.
const movements = `
WITH tasks AS (
  SELECT e.rowid AS receipt, e.task, e.window, e.by, e.at, d.title, c.stars
  FROM events e
  LEFT JOIN definitions d ON d.id = e.task
  LEFT JOIN completion_credits c ON c.task = e.task AND c.window = e.window
  WHERE e.kind = 'completed'
    AND NOT EXISTS (SELECT 1 FROM legacy_bounty_sources s WHERE s.source_task_id = e.task)
), bounties AS (
  SELECT b.*, COALESCE(c.title, d.title) AS title,
    COALESCE(c.scheduled_on, l.source_window) AS scheduled
  FROM bounty_completions b
  LEFT JOIN bounty_claims c ON c.id = b.subject_id
  LEFT JOIN legacy_bounty_completion_carriers l ON l.id = b.subject_id
  LEFT JOIN bounty_definitions d ON d.id = l.definition_id
), movements(id, kind, title, scheduled, at, stars, sender, recipient, reason, seq) AS (
  SELECT 'task:' || receipt, 'task', COALESCE(title, task), window, at, stars, NULL, by, NULL, 0
  FROM tasks
  UNION ALL
  SELECT 'task-change:' || x.id, 'task', COALESCE(t.title, t.task), t.window, x.at, t.stars,
    CASE WHEN x.previous IS NULL THEN t.by ELSE p.by END, x.by, x.reason, x.sequence
  FROM completion_corrections x
  JOIN tasks t ON t.task = x.task AND t.window = x.window
  LEFT JOIN completion_corrections p ON p.id = x.previous
  UNION ALL
  SELECT 'bounty:' || id, 'bounty', title, scheduled, completed_at,
    CASE WHEN credit_provenance = 'recorded' THEN credited_stars END, NULL, member, NULL, 0
  FROM bounties
  UNION ALL
  SELECT 'bounty-change:' || x.id, 'bounty', b.title, b.scheduled, x.corrected_at,
    CASE WHEN x.credit_provenance = 'recorded' THEN x.credited_stars END,
    x.from_member, x.to_member, x.reason, x.sequence
  FROM bounty_completion_corrections x JOIN bounties b ON b.id = x.completion_id
)
SELECT id, kind, title, scheduled, at, reason, stars IS NULL AS missingCredit,
  CASE WHEN sender = $member THEN -1 ELSE 1 END * COALESCE(stars, 0) AS delta,
  CASE WHEN sender = $member THEN recipient ELSE sender END AS otherMember,
  CASE WHEN seq = 0 THEN NULL WHEN sender IS NULL THEN 'restore'
    WHEN recipient IS NULL THEN 'undo' WHEN sender = $member THEN 'sent' ELSE 'received' END AS correction
FROM movements WHERE sender = $member OR recipient = $member
ORDER BY seq DESC, id DESC`;

export function readStarEntries(
  db: DatabaseSync,
  member: string,
  rewardIds: Set<string>,
): StarEntry[] {
  const entries = db
    .prepare(movements)
    .all({ $member: member })
    .map((row) =>
      starEntry.parse({ ...row, missingCredit: row.missingCredit === 1 }),
    );
  for (const row of db
    .prepare(
      "SELECT id, at, delta, reason FROM star_adjustments WHERE member = ? ORDER BY rowid DESC",
    )
    .all(member)) {
    entries.push(
      starEntry.parse({
        id: `adjustment:${row.id}`,
        at: row.at,
        delta: row.delta,
        kind: rewardIds.has(String(row.id)) ? "reward" : "adjustment",
        title: row.reason ?? "No reason recorded",
        reason: null,
        otherMember: null,
        correction: null,
        scheduled: null,
        missingCredit: false,
      }),
    );
  }
  return entries.sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}
