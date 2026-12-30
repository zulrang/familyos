"use client";
import { useCallback, useState } from "react";
import type { HouseholdMember } from "@/members/members";
import styles from "@/shared/Admin.module.css";
import { adminRequest, useAdminData } from "@/shared/admin-client";
import starsStyles from "./AdminStars.module.css";
import type { StarAudit, StarEntry } from "./star-audit";

const filters = {
  "All activity": () => true,
  "Task completions": (e) => e.kind === "task" && !e.correction,
  "Bounty completions": (e) => e.kind === "bounty" && !e.correction,
  "Reward purchases": (e) => e.kind === "reward",
  "Manual adjustments": (e) => e.kind === "adjustment",
  Corrections: (e) => e.correction !== null,
} satisfies Record<string, (entry: StarEntry) => boolean>;

function describe(entry: StarEntry, members: HouseholdMember[]) {
  if (entry.kind === "reward") return "Reward purchased";
  if (entry.kind === "adjustment")
    return entry.delta > 0 ? "Manual grant" : "Manual spend";
  const source = entry.kind === "task" ? "Task" : "Bounty";
  switch (entry.correction) {
    case "undo":
      return `${source} undone`;
    case "restore":
      return `${source} restored`;
    case "sent":
    case "received": {
      const person =
        members.find((m) => m.id === entry.otherMember)?.name ??
        entry.otherMember;
      return `${source} reassigned ${entry.correction === "sent" ? "to" : "from"} ${person}`;
    }
    case null:
      return `${source} completed`;
  }
}

export function StarAuditLog({
  member,
  members,
}: {
  member: HouseholdMember;
  members: HouseholdMember[];
}) {
  const read = useCallback(
    () =>
      adminRequest<StarAudit>(`stars?member=${encodeURIComponent(member.id)}`),
    [member.id],
  );
  const { state, reload } = useAdminData(read);
  const [filter, setFilter] = useState<keyof typeof filters>("All activity");
  const [day, setDay] = useState("");
  const [limit, setLimit] = useState(25);
  const timeZone = state.status === "ready" ? state.data.timeZone : undefined;
  const date = new Intl.DateTimeFormat("en-US", {
    timeZone,
    dateStyle: "medium",
    timeStyle: "long",
  });
  // The date input uses YYYY-MM-DD, even if the phone is in another zone.
  const localDay = new Intl.DateTimeFormat("sv-SE", { timeZone });
  const entries =
    state.status === "ready"
      ? state.data.entries.filter(
          (entry) =>
            filters[filter](entry) &&
            (!day || localDay.format(Date.parse(entry.at)) === day),
        )
      : [];
  return (
    <section
      className={`${styles.card} ${styles.form}`}
      aria-label="Star audit log"
    >
      <h2>{member.name}’s audit log</h2>
      {state.status === "loading" && <output>Loading activity…</output>}
      {state.status === "error" && (
        <>
          <p className={styles.error} role="alert">
            {state.error}
          </p>
          <button type="button" onClick={reload}>
            Try again
          </button>
        </>
      )}
      {state.status === "ready" && (
        <>
          <label>
            Activity type
            <select
              value={filter}
              onChange={(e) => {
                const value = e.target.value;
                if (isFilter(value)) setFilter(value);
                setLimit(25);
              }}
            >
              {Object.keys(filters).map((name) => (
                <option key={name}>{name}</option>
              ))}
            </select>
          </label>
          <label>
            Household date
            <input
              type="date"
              value={day}
              onChange={(e) => {
                setDay(e.target.value);
                setLimit(25);
              }}
            />
          </label>
          {day && (
            <button
              type="button"
              className={styles.quiet}
              onClick={() => {
                setDay("");
                setLimit(25);
              }}
            >
              All dates
            </button>
          )}
          <p className={styles.muted}>
            Shows whose balance changed. The wall doesn’t identify who tapped.
          </p>
          {entries.length === 0 ? (
            <p>No matching activity for {member.name}.</p>
          ) : (
            <>
              <output className={styles.muted}>
                {entries.length} {entries.length === 1 ? "entry" : "entries"} ·
                Newest first
              </output>
              <ol className={starsStyles.history}>
                {entries.slice(0, limit).map((entry) => (
                  <li key={entry.id}>
                    <div className={styles.row}>
                      <span>{describe(entry, members)}</span>
                      <strong className={starsStyles.delta}>
                        {entry.missingCredit
                          ? "No credit recorded"
                          : `${entry.delta > 0 ? "+" : ""}${entry.delta} ${Math.abs(entry.delta) === 1 ? "star" : "stars"}`}
                      </strong>
                    </div>
                    <strong>{entry.title}</strong>
                    {entry.reason && <p>{entry.reason}</p>}
                    {entry.scheduled && (
                      <span className={styles.muted}>
                        Scheduled for {entry.scheduled}
                      </span>
                    )}
                    <time className={styles.muted} dateTime={entry.at}>
                      {date.format(new Date(entry.at))}
                    </time>
                  </li>
                ))}
              </ol>
            </>
          )}
          {entries.length > limit && (
            <button
              type="button"
              className={styles.quiet}
              onClick={() => setLimit(limit + 25)}
            >
              Show older activity
            </button>
          )}
        </>
      )}
    </section>
  );
}

function isFilter(value: string): value is keyof typeof filters {
  return Object.hasOwn(filters, value);
}
