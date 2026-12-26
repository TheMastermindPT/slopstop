const cause = "The Project registry is damaged or was written by a newer Ragnarok.";

/**
 * The words for a Project registry that can't be read, shared by the Projects list's notice and
 * the add-repository outcome so both say the same (standing decision `shared-vocab-union`).
 */
export const registryBrokenWords = {
  title: "Saved Projects can't be read",
  /** What is wrong, alone: for an add that may have changed something. */
  cause,
  body: `${cause} Nothing was changed or reset.`,
} as const;
