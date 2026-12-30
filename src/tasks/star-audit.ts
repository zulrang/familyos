import { z } from "zod";

const receipt = z.object({
  id: z.string(),
  at: z.string().refine((value) => Number.isFinite(Date.parse(value))),
  delta: z.int(),
  title: z.string(),
});
const work = receipt.extend({
  kind: z.enum(["task", "bounty"]),
  scheduled: z.string(),
  missingCredit: z.boolean(),
});
export const starEntry = z.union([
  receipt.extend({
    kind: z.enum(["adjustment", "reward"]),
    correction: z.null(),
    reason: z.null(),
    otherMember: z.null(),
    scheduled: z.null(),
    missingCredit: z.literal(false),
  }),
  work.extend({
    correction: z.null(),
    reason: z.null(),
    otherMember: z.null(),
  }),
  work.extend({
    correction: z.enum(["undo", "restore"]),
    reason: z.string(),
    otherMember: z.null(),
  }),
  work.extend({
    correction: z.enum(["sent", "received"]),
    reason: z.string(),
    otherMember: z.string(),
  }),
]);
export type StarEntry = z.infer<typeof starEntry>;
export type StarAudit = { entries: StarEntry[]; timeZone: string };
