// SPDX-License-Identifier: GPL-3.0-or-later
// Worker-only calculation over stock SessionSpend, never a pricing model.
type Sample = {
  main: string;
  conversations: readonly {
    conversation: string;
    costs: { total: number };
    last: null | "unknown" | { entry: number; cost: number };
  }[];
};
export function sessionTotal(sample: Sample | null): number | undefined {
  if (!sample) return;
  let known = false,
    total = 0;
  for (const row of sample.conversations) {
    if (row.conversation === sample.main) {
      const answer = row.last;
      if (
        known ||
        !answer ||
        answer === "unknown" ||
        !Number.isSafeInteger(answer.entry) ||
        answer.entry < 1 ||
        !Number.isFinite(answer.cost) ||
        answer.cost < 0
      )
        return;
      known = true;
    }
    const amount = row.costs.total;
    if (!Number.isFinite(amount) || amount < 0) return;
    total += amount;
  }
  return known && Number.isFinite(total) ? total : undefined;
}
