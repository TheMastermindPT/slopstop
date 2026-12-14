import { CanonicalProjectActivationResultSchema, decodeStrict } from "@slopstop/protocol";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { listedRepository, registrationApi } from "./add-repository/registration-fake.js";
import { App } from "./app.js";
import { exposeApi, readyApi } from "./test-api.js";

const workspace = () => within(screen.getByRole("region", { name: "Project workspace" }));

/** Every icon an element holds: whether it is hidden from assistive technology, and its path. */
const icons = (element: HTMLElement) =>
  [...element.querySelectorAll("svg")].map((svg) => ({
    hidden: svg.getAttribute("aria-hidden"),
    path: svg.querySelector("path")?.getAttribute("d"),
  }));

// The Runa staves, written out here so the icon's own file cannot vouch for itself.
const info = "M12 2.5L21.5 12L12 21.5L2.5 12ZM12 7V7.5M10.5 11H12V17H13.5";
const circleX = "M12 2.5L21.5 12L12 21.5L2.5 12ZM9 9L15 15M15 9L9 15";

describe("the centre's note and error line", () => {
  it("LO-B2: says a cancelled add once, with the Runa info icon", async () => {
    exposeApi(registrationApi().api);
    render(<App />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole("button", { name: "Add existing repository" }));
    await screen.findByRole("heading", { level: 2, name: "Do you trust this repository?" });
    await user.keyboard("{Escape}");
    const notes = workspace().getAllByRole("status");
    expect(notes.map((note) => note.textContent)).toEqual(["Cancelled. Nothing was run."]);
    expect(notes.flatMap(icons)).toEqual([{ hidden: "true", path: info }]);
  });

  it("LO-B2: says a failed open once in the page, with the Runa circle-x icon", async () => {
    exposeApi(
      readyApi({
        listProjects: async () => listedRepository(),
        activateProject: async (request) =>
          decodeStrict(CanonicalProjectActivationResultSchema, {
            status: "unavailable",
            request,
            diagnostic: {
              code: "PROJECT_STORAGE_UNAVAILABLE",
              message: "Storage is unavailable.",
              retryable: true,
            },
          }),
      }),
    );
    render(<App />);
    await userEvent
      .setup()
      .click(await screen.findByRole("button", { name: "Open Project repository" }));
    const alerts = await screen.findAllByRole("alert");
    expect(alerts.map((alert) => alert.textContent)).toEqual([
      "PROJECT_STORAGE_UNAVAILABLE: Storage is unavailable.",
    ]);
    expect(alerts.flatMap(icons)).toEqual([{ hidden: "true", path: circleX }]);
  });
});
