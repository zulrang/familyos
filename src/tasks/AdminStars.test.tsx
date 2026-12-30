// @vitest-environment jsdom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { AdminStars, StarAdjustmentForm } from "./AdminStars";

const member = {
  id: "ellie",
  name: "Ellie",
  status: "active" as const,
  color: "#a9d8d2",
};
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
function form(balance = 4) {
  render(
    <StarAdjustmentForm
      member={member}
      balance={balance}
      onSaved={() => {}}
      onCancel={() => {}}
      onBusyChange={() => {}}
    />,
  );
}
test("Spend previews zero and rejects insufficient amounts before submitting", () => {
  form();
  fireEvent.click(screen.getByRole("button", { name: "Spend" }));
  fireEvent.change(screen.getByLabelText("Number of stars"), {
    target: { value: "4" },
  });
  expect(screen.getByRole("status")).toHaveTextContent("0 stars");
  fireEvent.change(screen.getByLabelText("Reason"), {
    target: { value: "Movie" },
  });
  expect(screen.getByRole("button", { name: "Spend stars" })).toBeEnabled();
  fireEvent.change(screen.getByLabelText("Number of stars"), {
    target: { value: "5" },
  });
  expect(screen.getByRole("status")).toHaveTextContent("Not enough stars");
  expect(screen.getByRole("button", { name: "Spend stars" })).toBeDisabled();
});
test("a lost response retries exactly the same adjustment and locks the payload", async () => {
  const fetcher = vi
    .fn()
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValueOnce(Response.json({ ok: true }));
  vi.stubGlobal("fetch", fetcher);
  vi.spyOn(window, "confirm").mockReturnValue(true);
  form();
  fireEvent.change(screen.getByLabelText("Reason"), {
    target: { value: "Helping" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Grant stars" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Cannot reach FamilyOS",
  );
  expect(screen.getByLabelText("Number of stars")).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Retry adjustment" }));
  await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
  expect(fetcher.mock.calls[0][1].body).toBe(fetcher.mock.calls[1][1].body);
  expect(JSON.parse(fetcher.mock.calls[1][1].body)).toMatchObject({
    member: "ellie",
    delta: 1,
    reason: "Helping",
  });
});

test("filters the full log and clears activity when selecting another member", async () => {
  const retired = { id: "old", name: "Sam", status: "retired" };
  const entry = {
    at: "2026-12-04T03:21:12Z",
    delta: 2,
    title: "Dishes",
    kind: "task",
    scheduled: "2026-12-04",
    correction: null,
  };
  const entries = [
    ...Array.from({ length: 25 }, (_, id) => ({ ...entry, id: String(id) })),
    {
      ...entry,
      id: "purchase",
      kind: "reward",
      delta: -4,
      title: "Movie",
      scheduled: null,
    },
  ];
  let offline = true;
  vi.stubGlobal("fetch", async (url: string) => {
    if (url.endsWith("/stars"))
      return Response.json({ members: [member, retired], balances: [] });
    if (url.endsWith("member=old") && offline) {
      offline = false;
      throw new Error("offline");
    }
    return Response.json({
      entries: url.endsWith("member=ellie") ? entries : [],
      timeZone: "America/New_York",
    });
  });
  render(<AdminStars />);
  fireEvent.click(
    await screen.findByRole("button", { name: "Show older activity" }),
  );
  expect(screen.getByText("Movie")).toBeVisible();
  fireEvent.change(screen.getByLabelText("Activity type"), {
    target: { value: "Reward purchases" },
  });
  expect(screen.queryByText("Dishes")).toBeNull();
  expect(screen.getByText("-4 stars")).toBeVisible();
  expect(screen.getByText(/10:21:12 PM/)).toBeVisible();
  fireEvent.change(screen.getByLabelText("Household date"), {
    target: { value: "2026-12-04" },
  });
  expect(screen.queryByText("Movie")).toBeNull();
  fireEvent.change(screen.getByLabelText("Household date"), {
    target: { value: "2026-12-03" },
  });
  expect(screen.getByText("Movie")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: /Sam/ }));
  expect(screen.queryByText("Movie")).toBeNull();
  fireEvent.click(await screen.findByRole("button", { name: "Try again" }));
  expect(
    await screen.findByText("No matching activity for Sam."),
  ).toBeVisible();
  expect(screen.getByLabelText("Activity type")).toHaveValue("All activity");
});
