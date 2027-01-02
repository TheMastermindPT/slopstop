import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

// jsdom has no modal dialog method: a stand-in that sets and removes the open attribute.
if (
  typeof HTMLDialogElement !== "undefined" &&
  HTMLDialogElement.prototype.showModal === undefined
) {
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute("open", "");
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.removeAttribute("open");
  };
}

// No test page has a top layer: a stand-in with no effect. `hidden` tells what shows.
if (typeof HTMLElement !== "undefined" && HTMLElement.prototype.showPopover === undefined) {
  HTMLElement.prototype.showPopover = () => undefined;
  HTMLElement.prototype.hidePopover = () => undefined;
}

// jsdom has no layout and no observer of it: a stand-in that never reports a size.
globalThis.ResizeObserver ??= class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

afterEach(() => {
  cleanup();
});
