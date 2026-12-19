"use client";

import {
  type ComponentType,
  type CSSProperties,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  type ActiveMember,
  type MemberId,
  type MemberTaskPalette,
  memberTaskPalette,
  onFillInk,
} from "@/members/members";
import { msToZonedDate } from "@/shared/time";
import { Avatar } from "@/shared/ui/Avatar";
import { Icon } from "@/shared/ui/Icon";
import { TaskRow, type TaskRowStatus } from "./TaskRow";
import styles from "./TasksBoard.module.css";
import {
  type AvailableBounty,
  type ClaimedBounty,
  type ClaimId,
  isUnfinishedBountyClaim,
  type Occurrence,
  type OfferingId,
  type TasksViewRead,
} from "./types";
import { occurrencesForColumn } from "./view";

type BoardLocation =
  | { kind: "board" }
  | { kind: "member"; member: MemberId }
  | { kind: "bounties" };

type TaskGroup = {
  location: Extract<BoardLocation, { kind: "member" }>;
  key: string;
  name: string;
  palette: MemberTaskPalette;
  done: number;
  total: number;
  rows: Occurrence[];
  bounties: ClaimedBounty[];
};

export type TaskActions = {
  onComplete: (row: Occurrence) => void;
  onSkip: (row: Occurrence) => void;
  onEdit: (row: Occurrence) => void;
  onCompleteBounty: (row: ClaimedBounty) => void;
  onReleaseBounty: (row: ClaimedBounty) => void;
  onClaimBounty: (row: AvailableBounty) => void;
  mutatingBountyClaims: ReadonlySet<ClaimId>;
  mutatingBountyOfferings: ReadonlySet<OfferingId>;
};

export type MemberDayProps = {
  memberId: MemberId;
  day: Date;
  timeZone: string;
  calendarId: string | null;
};

type MemberDayIntegration = {
  Component: ComponentType<MemberDayProps>;
  day: Date;
  timeZone: string;
  calendarId: string | null;
};

const BOARD_PREVIEW_COUNT = 3;
const CHECK_HOLD_MS = 650;
const CHECK_FOLD_MS = 180;

function bountyOfferingsByReward(
  offerings: readonly AvailableBounty[],
): AvailableBounty[] {
  return [...offerings].sort((left, right) => right.stars - left.stars);
}

function paletteStyle(palette: MemberTaskPalette): CSSProperties {
  return {
    "--task-accent": palette.accent,
    "--task-panel": palette.panel,
    "--task-header": palette.header,
    "--task-ink": palette.ink,
    "--task-control": palette.control,
    "--task-on-control": palette.onControl,
  } as CSSProperties;
}

function statusFor(row: Occurrence): TaskRowStatus {
  switch (row.state) {
    case "done":
      return { kind: "done" };
    case "skipped":
      return { kind: "skipped", reason: row.reason };
    default:
      return { kind: "open" };
  }
}

function Progress({ group }: { group: TaskGroup }) {
  return (
    <progress
      className={styles.progress}
      aria-label={`${group.name} completed tasks`}
      max={group.total || 1}
      value={group.done}
    />
  );
}

function GroupAvatar({ group }: { group: TaskGroup }) {
  return (
    <Avatar
      name={group.name}
      size={48}
      ring={false}
      surface={{
        soft: group.palette.accent,
        ink: onFillInk(group.palette.accent),
      }}
    />
  );
}

type Checkoff = {
  phase: "completing" | "leaving";
  slots: ReadonlyMap<string, number>;
};

function GroupTasks({
  group,
  onOpen,
  onComplete,
  onSkip,
  onEdit,
  onCompleteBounty,
  onReleaseBounty,
  mutatingBountyClaims,
}: TaskActions & {
  group: TaskGroup;
  onOpen?: () => void;
}) {
  const preview = onOpen !== undefined;
  const [checkoff, setCheckoff] = useState<Checkoff | null>(null);
  const slots = checkoff?.slots;
  useEffect(() => {
    if (!slots) return;
    const fade = window.setTimeout(() => {
      setCheckoff({ phase: "leaving", slots });
    }, CHECK_HOLD_MS);
    const clear = window.setTimeout(
      () => setCheckoff(null),
      CHECK_HOLD_MS + CHECK_FOLD_MS,
    );
    return () => {
      window.clearTimeout(fade);
      window.clearTimeout(clear);
    };
  }, [slots]);

  const bounties = group.bounties
    .filter((row) => row.state.kind !== "released")
    .map((row) => ({
      key: `claim:${row.claim.id}`,
      row,
      kind: "bounty" as const,
      finished: row.state.kind === "completed",
    }));
  const assigned = group.rows.map((row) => ({
    key: `task:${row.task}:${row.window}`,
    row,
    kind: "assigned" as const,
    finished: row.state === "done" || row.state === "skipped",
  }));
  const work = [...bounties, ...assigned];
  const finished = [...assigned, ...bounties].filter(
    (item) => item.finished && !slots?.has(item.key),
  );
  const remainingWork = work.filter(
    (item) => !item.finished && !slots?.has(item.key),
  );
  if (slots) {
    for (const [key, index] of [...slots].sort((a, b) => a[1] - b[1])) {
      const item = work.find((candidate) => candidate.key === key);
      if (item) remainingWork.splice(index, 0, item);
    }
  }
  const visibleWork = preview
    ? remainingWork.slice(0, BOARD_PREVIEW_COUNT)
    : remainingWork;

  function taskRow(item: (typeof work)[number], index: number) {
    const { key } = item;
    const pending =
      item.kind === "bounty" && mutatingBountyClaims.has(item.row.claim.id);
    const feedback =
      checkoff?.slots.has(key) && (item.finished || pending)
        ? { kind: checkoff.phase }
        : null;
    function complete() {
      if (feedback || pending) return;
      if (!item.finished) {
        setCheckoff({
          phase: "completing",
          slots: new Map(slots).set(key, index),
        });
      }
      if (item.kind === "assigned") onComplete(item.row);
      else onCompleteBounty(item.row);
    }
    if (item.kind === "bounty") {
      const { row } = item;
      return (
        <TaskRow
          key={key}
          label={row.claim.title}
          stars={row.claim.stars}
          status={feedback ?? { kind: item.finished ? "done" : "open" }}
          mutationPending={pending}
          onComplete={!item.finished || feedback ? complete : undefined}
          onRelease={
            !preview && (!item.finished || feedback)
              ? () => onReleaseBounty(row)
              : undefined
          }
        />
      );
    }
    const { row } = item;
    return (
      <TaskRow
        key={key}
        label={row.title}
        time={row.time}
        status={feedback ?? statusFor(row)}
        onComplete={row.assignee !== null ? complete : undefined}
        onSkip={
          !preview &&
          (feedback || row.state === "pending" || row.state === "claimed")
            ? () => onSkip(row)
            : undefined
        }
        onEdit={!preview ? () => onEdit(row) : undefined}
      />
    );
  }
  return (
    <div className={styles.groupTasks}>
      {remainingWork.length === 0 ? (
        <div className={styles.empty}>
          <Icon name="check" size={32} />
          <p>
            {group.total > 0 && group.done === group.total
              ? "All done for today"
              : group.rows.length > 0 || group.bounties.length > 0
                ? "Nothing left to do"
                : "No tasks today"}
          </p>
        </div>
      ) : (
        visibleWork.map(taskRow)
      )}
      <div className={styles.taskFooter}>
        {preview && remainingWork.length > visibleWork.length ? (
          <button type="button" className={styles.more} onClick={onOpen}>
            {remainingWork.length - visibleWork.length} more{" "}
            {remainingWork.length - visibleWork.length === 1 ? "task" : "tasks"}
            <Icon name="chevron-right" size={20} />
          </button>
        ) : null}
        {finished.length > 0 ? (
          <details className={styles.finished}>
            <summary>
              {finished.length} completed or skipped
              <Icon name="chevron-right" size={20} />
            </summary>
            {finished.map(taskRow)}
          </details>
        ) : null}
      </div>
    </div>
  );
}

function memberTaskGroup(
  member: ActiveMember,
  tasks: TasksViewRead,
): TaskGroup {
  const progress = tasks.progress.find((row) => row.member === member.id);
  return {
    key: `member:${member.id}`,
    location: { kind: "member", member: member.id },
    name: member.name,
    palette: memberTaskPalette(member.color),
    done: progress?.done ?? 0,
    total: progress?.total ?? 0,
    rows: occurrencesForColumn(
      tasks.occurrences.filter(
        (row) => row.assignee === member.id && row.state !== "expired",
      ),
    ),
    bounties: tasks.bountyClaims.filter(
      (row) => row.claim.member === member.id,
    ),
  };
}

function remainingCount(group: TaskGroup): number {
  return (
    group.rows.filter(
      (row) => row.state === "pending" || row.state === "claimed",
    ).length + group.bounties.filter(isUnfinishedBountyClaim).length
  );
}

function MemberTasksSection({
  group,
  ...actions
}: TaskActions & { group: TaskGroup }) {
  return (
    <section className={styles.focusTasks} aria-label={`${group.name} tasks`}>
      <header className={styles.focusHeader}>
        <GroupAvatar group={group} />
        <div>
          <h2>{group.name}’s tasks</h2>
          <p>{remainingCount(group)} remaining</p>
        </div>
      </header>
      <GroupTasks key={group.key} {...actions} group={group} />
    </section>
  );
}

export function MemberTasks({
  member,
  tasks,
  ...actions
}: TaskActions & { member: ActiveMember; tasks: TasksViewRead }) {
  const group = memberTaskGroup(member, tasks);
  return (
    <div className={styles.boardScreen}>
      <div className={styles.memberTasks} style={paletteStyle(group.palette)}>
        <MemberTasksSection {...actions} group={group} />
      </div>
    </div>
  );
}

export function TasksBoard({
  members,
  tasks,
  memberDay,
  ...actions
}: TaskActions & {
  members: ActiveMember[];
  tasks: TasksViewRead;
  memberDay?: MemberDayIntegration;
}) {
  const [location, setLocation] = useState<BoardLocation>({ kind: "board" });
  const scrollRef = useRef<HTMLDivElement>(null);
  const boardScroll = useRef(0);
  const returnKey = useRef<string | null>(null);
  const boardHeaders = useRef(new Map<string, HTMLButtonElement>());
  const backRef = useRef<HTMLButtonElement>(null);
  const groups = members.map((member) => memberTaskGroup(member, tasks));
  const selected = groups.find(
    (group) =>
      location.kind === "member" && group.location.member === location.member,
  );
  const bountySelected = location.kind === "bounties";

  function open(group: TaskGroup) {
    if (!selected && !bountySelected) {
      boardScroll.current = scrollRef.current?.scrollTop ?? 0;
      returnKey.current = group.key;
    }
    setLocation(group.location);
    requestAnimationFrame(() => {
      if (scrollRef.current) scrollRef.current.scrollTop = 0;
      backRef.current?.focus({ preventScroll: true });
    });
  }

  function openBounties() {
    if (!selected && !bountySelected) {
      boardScroll.current = scrollRef.current?.scrollTop ?? 0;
    }
    setLocation({ kind: "bounties" });
    requestAnimationFrame(() => {
      if (scrollRef.current) scrollRef.current.scrollTop = 0;
      backRef.current?.focus({ preventScroll: true });
    });
  }

  function back() {
    setLocation({ kind: "board" });
    requestAnimationFrame(() => {
      if (scrollRef.current) scrollRef.current.scrollTop = boardScroll.current;
      if (returnKey.current) {
        boardHeaders.current
          .get(returnKey.current)
          ?.focus({ preventScroll: true });
      }
    });
  }

  return (
    <div className={styles.boardScreen}>
      {selected || bountySelected ? (
        <div className={styles.focusNavigation}>
          <button
            ref={backRef}
            type="button"
            className={styles.back}
            onClick={back}
          >
            <Icon name="chevron-left" size={22} /> Family Board
          </button>
          <nav className={styles.memberPicker} aria-label="Member tasks">
            {groups.map((group) => (
              <div key={group.key} style={paletteStyle(group.palette)}>
                <button
                  type="button"
                  className={styles.memberChoice}
                  aria-label={`View tasks for ${group.name}`}
                  aria-pressed={selected?.key === group.key}
                  onClick={() => open(group)}
                >
                  <GroupAvatar group={group} />
                  <span>{group.name}</span>
                </button>
              </div>
            ))}
            <button
              type="button"
              className={styles.memberChoice}
              aria-label="Bounties"
              aria-pressed={bountySelected}
              onClick={openBounties}
            >
              <Icon name="star" size={22} />
              <span>Bounties</span>
            </button>
          </nav>
        </div>
      ) : (
        <div className={styles.boardHeading}>
          <h2>Family Board</h2>
          <button
            type="button"
            className={styles.bountiesEntry}
            onClick={openBounties}
          >
            <Icon name="star" size={22} /> Bounties
          </button>
        </div>
      )}
      <div ref={scrollRef} className={styles.scroll}>
        {!selected && !bountySelected ? (
          <div className={styles.board}>
            {groups.map((group) => (
              <section
                key={group.key}
                className={styles.memberCard}
                style={paletteStyle(group.palette)}
                aria-label={`${group.name} tasks`}
              >
                <header className={styles.cardHeader}>
                  <h2 aria-label={group.name}>
                    <button
                      ref={(node) => {
                        if (node) boardHeaders.current.set(group.key, node);
                        else boardHeaders.current.delete(group.key);
                      }}
                      type="button"
                      className={styles.memberHeader}
                      aria-label={`View tasks for ${group.name}`}
                      onClick={() => open(group)}
                    >
                      <GroupAvatar group={group} />
                      <span>{group.name}</span>
                      <Icon name="chevron-right" size={24} />
                      <span className={styles.progressLabel}>
                        <span>
                          {group.done}/{group.total} done
                        </span>
                        <Progress group={group} />
                      </span>
                    </button>
                  </h2>
                </header>
                <GroupTasks
                  {...actions}
                  group={group}
                  onOpen={() => open(group)}
                />
              </section>
            ))}
          </div>
        ) : null}
        {selected ? (
          <div className={styles.focus} style={paletteStyle(selected.palette)}>
            <MemberTasksSection {...actions} group={selected} />
            <aside className={styles.focusSummary}>
              <div className={styles.progressSummary}>
                <p>Today’s progress</p>
                <div className={styles.bigProgress}>
                  {selected.done}
                  <span>/{selected.total}</span>
                </div>
                <Progress group={selected} />
                <h2>
                  {selected.total > 0 && selected.done === selected.total
                    ? "All done for today"
                    : "One task at a time"}
                </h2>
              </div>
              {memberDay ? (
                <memberDay.Component
                  key={`${msToZonedDate(memberDay.day.getTime(), memberDay.timeZone)}:${memberDay.timeZone}:${memberDay.calendarId}`}
                  memberId={selected.location.member}
                  day={memberDay.day}
                  timeZone={memberDay.timeZone}
                  calendarId={memberDay.calendarId}
                />
              ) : null}
            </aside>
          </div>
        ) : null}
        {bountySelected ? (
          <section className={styles.bountyFocus} aria-label="Bounties">
            <header className={styles.bountyHeader}>
              <div>
                <p className={styles.bountyEyebrow}>
                  A little help. A happy home.
                </p>
                <h2>Available Bounties</h2>
                <p>
                  Pick some work. Choose who will take it. Earn Stars when it’s
                  done.
                </p>
              </div>
            </header>
            <div className={styles.bountyContext}>
              <strong>{tasks.availableBounties.length} available</strong>
              <span>Every bit of help counts</span>
            </div>
            <div className={styles.bountyList}>
              {tasks.availableBounties.length === 0 ? (
                <div className={styles.empty}>
                  <Icon name="star" size={32} />
                  <p>No Bounties available</p>
                </div>
              ) : (
                bountyOfferingsByReward(tasks.availableBounties).map((row) => (
                  <article key={row.id} className={styles.bountyRow}>
                    <div className={styles.bountyReward}>
                      <div>
                        <Icon name="star" size={36} />
                        <strong>{row.stars}</strong>
                      </div>
                      <span>
                        {row.stars === 1 ? "Star" : "Stars"} on completion
                      </span>
                    </div>
                    <h3 className={styles.bountyTitle}>
                      <Icon name="list" size={30} />
                      <span>{row.title}</span>
                    </h3>
                    <button
                      type="button"
                      className={styles.bountyClaim}
                      aria-label={`Claim ${row.title}`}
                      disabled={actions.mutatingBountyOfferings.has(row.id)}
                      onClick={() => actions.onClaimBounty(row)}
                    >
                      Claim
                      <Icon name="chevron-right" size={20} />
                    </button>
                  </article>
                ))
              )}
            </div>
          </section>
        ) : null}
      </div>
    </div>
  );
}
