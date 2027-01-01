const problem = "The saved list is damaged, or a newer Ragnarok wrote it";
const cause = `${problem}.`;

/**
 * The words for a Project registry that can't be read, shared by the Projects list's notice, the
 * add-repository outcome and the removal, so all say the same (standing decision
 * `shared-vocab-union`).
 */
export const registryBrokenWords = {
  title: "Saved Projects can't be read",
  /** What is wrong, with no full stop: for a sentence that goes on. */
  problem,
  /** What is wrong, alone: for an add that may have changed something. */
  cause,
  body: `${cause} Nothing was changed or reset.`,
} as const;
