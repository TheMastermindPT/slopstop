import type {
  CanonicalProjectActivationResult,
  CanonicalProjectSwitchResult,
  HarnessStatus,
  ProjectId,
} from "@slopstop/protocol";
import {
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import { AddRepositorySheet } from "./add-repository/flow-view.js";
import { useAddRepository } from "./add-repository/use-add-repository.js";
import { busyAnnouncement } from "./busy-announcement.js";
import {
  ConversationMemoryProvider,
  createConversationMemory,
} from "./conversation/conversation-memory.js";
import { createReplyStore, ReplyStoreProvider } from "./conversation/reply-store.js";
import {
  type CentreAction,
  closesFirst,
  type Finding,
  found,
  noFindings,
  type RemovalTold,
  updatingText,
} from "./project-row-state.js";
import { ProjectsSidebar } from "./projects/projects-sidebar.js";
import { type ListState, notReadyWords, sharedNames } from "./projects-list.js";
import styles from "./projects-workspace.module.css";
import { RemovalSheet } from "./remove-from-list/removal-view.js";
import { useRemoveFromList } from "./remove-from-list/use-remove-from-list.js";
import { focusEclipse } from "./safe-mode-view.js";
import type { SheetMessage } from "./sheet/sheet.js";
import { useAfterSheet } from "./sheet/use-after-sheet.js";
import { AttentionSidebar } from "./shell/attention-sidebar.js";
import { attentionHeadingId, projectsHeadingId, workHeadingId } from "./shell/focus-headings.js";
import { type Destination, Rail } from "./shell/rail.js";
import { centreSelector, dimSelector, ShellFrame, type SidebarPlace } from "./shell/shell-frame.js";
import { SkipLink } from "./shell/skip-link.js";
import { TitleBar } from "./shell/title-bar.js";
import { isNarrowNow, useNarrowWindow } from "./shell/use-narrow-window.js";
import { useZoneKeys } from "./shell/use-zone-keys.js";
import { type Busy, needsUpgrade, projectUpgrade, type UpdateEnd } from "./use-project-upgrade.js";
import {
  releaseFailedView,
  rememberNames,
  type Session,
  sessionAfterRemoval,
  useRegistrationCapability,
  viewAfterRemoval,
  workspaceFlowHost,
  workspaceRemovalHost,
} from "./workspace-hooks.js";
import { type View, WorkspaceSection } from "./workspace-view.js";

const progressText = { opening: "Opening Project…", updating: updatingText, idle: "" };
/** What the centre says when it cannot tell which Project the harness holds open. */
const selectionNotConfirmed =
  "Project selection could not be confirmed. Refresh the connection before trying again.";
type Active = Extract<Session, { activation: unknown }>["activation"];

/** Why an outcome's Show found no row, when the list was read: it failed, or it is an old one. */
const rowNotShown = "This Project isn't in the list on screen. Use Refresh to read the list again.";

/**
 * Why a user's button (Refresh, or the read-failure notice's) may not start a list read now, first
 * match wins; `undefined` when it may. The workspace's own re-reads are not under this rule: only a
 * harness that is not ready stops them.
 */
function refreshBlock(ready: boolean, busy: Busy, list: ListState): string | undefined {
  if (busy !== undefined) return busyAnnouncement;
  if (!ready) return notReadyWords;
  if (list.status === "loading") return "Loading saved Projects…";
  return undefined;
}

/** The view once a new selection starts: an earlier failed release keeps no reason (D44). */
function withoutReleaseReason(view: View): View {
  return view?.mode === "release-failed" ? { ...view, diagnostic: undefined } : view;
}

/** Whether `element` is in the frame's centre. An open Sheet is drawn there but is not the centre. */
const inCentre = (element: Element | null) =>
  element !== null &&
  element.closest(centreSelector) !== null &&
  element.closest("dialog") === null;

const headingIdOf = (destination: Destination) =>
  destination === "projects" ? projectsHeadingId : attentionHeadingId;

const focusHeadingOf = (destination: Destination, options?: FocusOptions) =>
  document.getElementById(headingIdOf(destination))?.focus(options);

const focusWorkHeading = () => document.getElementById(workHeadingId)?.focus();

/**
 * Whether the frame stacks the open sidebar above the centre instead of drawing it over: the style
 * owns that width, and takes the dimmed area away there.
 */
function stacked(): boolean {
  const dim = document.querySelector(dimSelector);
  return dim !== null && getComputedStyle(dim).display === "none";
}

/** Whether a press on `target` is on the dimmed centre. */
const onDimmed = (target: EventTarget | null) =>
  target instanceof Element && target.matches(dimSelector);

/** Whether focus on `target` is in the centre while the sidebar is drawn over it. */
const underSidebar = (target: EventTarget | null) =>
  target instanceof Element && inCentre(target) && !stacked();

/**
 * While a sidebar is drawn over the centre (`over`), closes it on Esc, on a press on the dimmed
 * centre and when focus moves into the centre, whoever moves it. Esc is heard before any Sheet's own
 * handler, so one press closes one thing.
 */
function useClosingRules(
  over: boolean,
  close: () => void,
  railItem: RefObject<HTMLButtonElement | null>,
) {
  useEffect(() => {
    if (!over) return;
    const onKey = (event: KeyboardEvent) => {
      // A repeat belongs to the press that began it, which may have closed a Sheet.
      if (event.key !== "Escape" || event.repeat) return;
      if (document.querySelector("dialog[open]") === null) close();
    };
    const onPress = (event: MouseEvent) => {
      if (!onDimmed(event.target)) return;
      railItem.current?.focus();
      close();
    };
    const onFocus = (event: FocusEvent) => {
      if (underSidebar(event.target)) close();
    };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("click", onPress);
    document.addEventListener("focusin", onFocus);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("click", onPress);
      document.removeEventListener("focusin", onFocus);
    };
  }, [over, close, railItem]);
}

/**
 * Keeps focus from staying under a sidebar that a resize or a zoom draws over the centre: no focus
 * event tells of it. The start rule decides: while the sidebar must be open its heading takes the
 * focus, with no scroll of its list, else the sidebar closes and focus stays.
 */
function useUncoveredFocus(
  sidebar: Readonly<{ narrow: boolean; over: boolean; destination: Destination }>,
  startsOpen: boolean,
  close: () => void,
) {
  const { narrow, over, destination } = sidebar;
  const uncover = useEffectEvent(() => {
    // `over` is the last render's answer; a window that is wide by now covers nothing.
    const covers = over && isNarrowNow();
    if (!covers || !underSidebar(document.activeElement)) return;
    if (startsOpen) focusHeadingOf(destination, { preventScroll: true });
    else close();
  });
  useLayoutEffect(() => {
    if (!narrow) return;
    const onResize = () => uncover();
    onResize();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [narrow]);
}

/**
 * Whether the sidebar of a narrow window is open. `startsOpen` is the start rule, asked each time
 * the window becomes narrow: in the render of the change itself, so a sidebar that stays never
 * leaves the page between.
 */
function useOpenWhenNarrow(narrow: boolean, startsOpen: boolean) {
  const [open, setOpen] = useState(startsOpen);
  const [wasNarrow, setWasNarrow] = useState(narrow);
  if (wasNarrow !== narrow) {
    setWasNarrow(narrow);
    if (narrow) setOpen(startsOpen);
  }
  return [open, setOpen] as const;
}

/** The Projects sidebar's element, and where it was scrolled to when it last left the page. */
function useProjectsScroll() {
  const element = useRef<HTMLElement>(null);
  const position = useRef(0);
  const ref = useCallback((sidebar: HTMLElement) => {
    element.current = sidebar;
    // As it leaves, whatever made it leave.
    return () => {
      position.current = sidebar.scrollTop;
      element.current = null;
    };
  }, []);
  const restore = useCallback(() => {
    if (element.current !== null) element.current.scrollTop = position.current;
  }, []);
  return { element, ref, restore };
}

/**
 * Hands focus to the rail's current item when the sidebar leaves the page (`inPage` turns false)
 * with focus inside it. Answers the ref of the element that holds the sidebar.
 */
function useFocusAfterLeaving(inPage: boolean, railItem: RefObject<HTMLButtonElement | null>) {
  /** Whether focus was in the sidebar as it left. */
  const held = useRef(false);
  useLayoutEffect(() => {
    if (!inPage && held.current) railItem.current?.focus();
    held.current = false;
  }, [inPage, railItem]);
  return useCallback(
    (sidebar: HTMLDivElement) => () => {
      held.current = sidebar.contains(document.activeElement);
    },
    [],
  );
}

/**
 * Keeps focus on the work area's heading through an open that gave it focus: the opened view
 * replaces the heading that took it, and the new one takes it from the body (D62), never from a
 * place the user moved it to. Answers a ref the caller sets to true as such an open starts.
 */
function useFocusThroughOpening(view: View, busy: Busy) {
  const opening = useRef(false);
  useLayoutEffect(() => {
    if (!opening.current) return;
    if (document.activeElement === document.body) focusWorkHeading();
    if (busy === undefined) opening.current = false;
  }, [view, busy]);
  return opening;
}

/**
 * Moves the focus to the centre's eclipse once a try has ended in a failure. Answers a ref that
 * the caller sets to true when the centre asked for that try, or when an update failed by itself;
 * another opening that fails leaves the focus where it is.
 */
function useFocusOnFailure(view: View, busy: Busy) {
  const wanted = useRef(false);
  useLayoutEffect(() => {
    if (busy !== undefined || !wanted.current) return;
    wanted.current = false;
    if (view !== null && view.mode !== "active") focusEclipse();
  }, [view, busy]);
  return wanted;
}

/**
 * Calls `reopen` when the harness connection changes: it clears the view. Once the page is drawn
 * with the sidebar over the centre (`over`), the sidebar's heading takes the focus a leaving strip
 * handed to the centre (D59).
 */
function useReopenOnConnection(
  connection: Readonly<{ ready: boolean; attempt: number }>,
  reopen: () => void,
  sidebar: Readonly<{ open: boolean; over: boolean; destination: Destination }>,
) {
  const { ready, attempt } = connection;
  const reconnected = useRef(false);
  useEffect(() => {
    reconnected.current = true;
    reopen();
  }, [ready, attempt, reopen]);
  useLayoutEffect(() => {
    if (!reconnected.current || !sidebar.open) return;
    reconnected.current = false;
    if (sidebar.over && inCentre(document.activeElement)) focusHeadingOf(sidebar.destination);
  });
}

/**
 * The one sidebar: which destination it shows, whether a narrow window has it in the page, and
 * where the Projects sidebar was scrolled to.
 */
function useSidebar({
  ready,
  attempt,
  startsOpen,
  view,
  busy,
}: Readonly<{ ready: boolean; attempt: number; startsOpen: boolean; view: View; busy: Busy }>) {
  const narrow = useNarrowWindow();
  const [destination, setDestination] = useState<Destination>("projects");
  const [open, setOpen] = useOpenWhenNarrow(narrow, startsOpen);
  const over = narrow && open;
  const inPage = !narrow || open;

  const railItem = useRef<HTMLButtonElement>(null);
  const sidebarRef = useFocusAfterLeaving(inPage, railItem);
  const close = useCallback(() => setOpen(false), [setOpen]);
  useClosingRules(over, close, railItem);
  useUncoveredFocus({ narrow, over, destination }, startsOpen, close);

  const scroll = useProjectsScroll();
  const { restore } = scroll;
  const wasInPage = useRef(inPage);
  useLayoutEffect(() => {
    const returned = inPage && !wasInPage.current;
    wasInPage.current = inPage;
    if (returned && !narrow) restore();
  }, [inPage, narrow, restore]);

  const opening = useFocusThroughOpening(view, busy);
  /**
   * Moves focus to the centre as an open starts: from an overlay sidebar, which closes, and at any
   * width from a Sheet that has just left (`fromSheet`), which leaves focus nowhere.
   */
  function leaveForWork(fromSheet: boolean) {
    if (!narrow && !fromSheet) return;
    opening.current = true;
    focusWorkHeading();
    if (narrow) close();
  }

  const reopen = useCallback(() => {
    opening.current = false;
    setOpen(true);
  }, [opening, setOpen]);
  useReopenOnConnection({ ready, attempt }, reopen, { open, over, destination });

  /** Makes `next`'s sidebar current and open at once. */
  const showAtOnce = (next: Destination) =>
    flushSync(() => {
      setDestination(next);
      setOpen(true);
    });

  /** For a flow that hands focus back to a control of the Projects sidebar. */
  const showProjects = () => showAtOnce("projects");

  /**
   * Puts `next`'s sidebar in the one sidebar place, opening it in a narrow window, and moves focus
   * to its heading. A Projects sidebar that returns gets its scroll position back after its heading
   * took focus: that focus scrolls the list to the top (D17). A flow's hand-back (`showProjects`)
   * sets nothing back: the control it focuses scrolls itself into view.
   */
  function show(next: Destination) {
    const returning = scroll.element.current === null;
    showAtOnce(next);
    focusHeadingOf(next);
    if (returning) restore();
  }

  /** A press on the rail: in a narrow window the current item also closes its open sidebar. */
  function press(next: Destination) {
    const closes = over && next === destination;
    if (closes) close();
    else show(next);
  }

  return {
    destination,
    narrow: narrow ? narrowPlace(open) : undefined,
    railItem,
    sidebarRef,
    projectsRef: scroll.ref,
    showProjects,
    leaveForWork,
    show,
    press,
  };
}

/** What the frame and the rail say of a narrow window's sidebar. */
const narrowPlace = (open: boolean): Readonly<{ place: SidebarPlace; shown: boolean }> => ({
  place: open ? "overlay" : "closed",
  shown: open,
});

export function ProjectsWorkspace({
  status,
  strip,
}: {
  status: HarnessStatus;
  /** The harness status and its strip, above the centre. */
  strip: ReactNode;
}) {
  const ready = status.state === "ready";
  const attempt = "attempt" in status ? status.attempt : 0;
  const [list, setList] = useState<ListState>({ status: "idle" });
  const [conversationMemory] = useState(createConversationMemory);
  const [replyStore] = useState(() => createReplyStore(window.slopstop));
  const [session, setSession] = useState<Session>({ kind: "none" });
  const [view, setView] = useState<View>(null);
  const [error, setError] = useState<string | null>(null);
  /** The centre's one note: how the latest add or removal ended. The next one's press clears it. */
  const [note, setNote] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState<Busy>(undefined);
  /** What each opening and update found, for the rows and the centre. */
  const [findings, dispatchFinding] = useReducer(found, noFindings);
  /** Counts the answers that leave a Project in view not open normally: each is read out. */
  const [answer, countAnswer] = useReducer((count: number) => count + 1, 0);
  const failureTakesFocus = useFocusOnFailure(view, busy);
  const capability = useRegistrationCapability(ready, attempt);
  /** The latest announcement, numbered: the Sheet copies only the ones later than `sheetSince`. */
  const [announcement, setAnnouncement] = useState<SheetMessage>({ sequence: 0, text: "" });
  /**
   * The number of the last announcement the add Sheet must not copy: the last one made before it
   * was asked for, or a later one the page made while the Sheet was still closed (the folder
   * dialog was open). What the flow itself announces as the Sheet opens stays later than it.
   */
  const [sheetSince, setSheetSince] = useState(0);
  /** The number of the last announcement made before the removal Sheet was asked for. */
  const [removalSince, setRemovalSince] = useState(0);
  const lastSequence = useRef(0);
  /** Whether a Sheet is open, for an announcement made outside a render. */
  const sheetOpen = useRef(false);
  const say = useCallback((text: string, fromFlow: boolean) => {
    lastSequence.current += 1;
    const sequence = lastSequence.current;
    setAnnouncement({ sequence, text });
    if (!fromFlow && !sheetOpen.current) setSheetSince(sequence);
  }, []);
  const {
    announce,
    announceInFlow,
    announceAfterSheet,
    drop: dropWaitingWords,
  } = useAfterSheet(say, sheetOpen);
  const names = useRef(new Map<ProjectId, string>());
  const [newProjectId, setNewProjectId] = useState<ProjectId | undefined>(undefined);
  useZoneKeys();
  // A Project in view that leaves the list (removed from it) closes the view and leaves the bar.
  useEffect(() => {
    if (view === null || list.status !== "listed") return;
    if (!list.projects.some((project) => project.projectId === view.projectId)) setView(null);
  }, [list, view]);
  const epoch = useRef(0);
  /** The number of the latest list read that started. */
  const request = useRef(0);
  const learn = useCallback(
    (finding: Finding) => dispatchFinding({ finding, read: request.current }),
    [],
  );
  const selecting = useRef(false);
  const upgrade = projectUpgrade({
    isCurrent: (generation) => generation === epoch.current,
    setBusy,
    present: opened,
    refresh: () => void refresh(),
    started: (projectId) => learn({ kind: "update-started", projectId }),
    notRegistered: (projectId) => {
      learn({ kind: "not-registered", projectId });
      setView(null);
      setError("This Project is not registered.");
    },
    notUpdated: (projectId, diagnostic) => {
      learn({ kind: "not-updated", projectId, diagnostic });
      countAnswer();
      failureTakesFocus.current = true;
    },
  });
  const refresh = useCallback(async () => {
    if (!ready) return;
    const current = ++request.current;
    const generation = epoch.current;
    setList({ status: "loading" });
    try {
      const result = await window.slopstop.listProjects();
      rememberNames(names.current, result);
      if (generation !== epoch.current || current !== request.current) return;
      setList(result);
      if (result.status === "listed") learn({ kind: "list", projects: result.projects });
    } catch {
      if (generation === epoch.current && current === request.current)
        setList({ status: "broken", code: "PROJECT_LIST_TRANSPORT_FAILED" });
    }
  }, [ready, learn]);
  useEffect(() => {
    epoch.current += 1;
    conversationMemory.newEpoch();
    replyStore.newConnection();
    selecting.current = false;
    setBusy(undefined);
    setSession({ kind: "none" });
    setView(null);
    setError(null);
    learn({ kind: "new-connection" });
    if (ready) void refresh();
    else setList({ status: "idle" });
    return () => {
      epoch.current += 1;
      request.current += 1;
    };
  }, [ready, attempt, refresh, conversationMemory, replyStore, learn]);

  const nameOf = (projectId: ProjectId) => names.current.get(projectId) ?? projectId.slice(0, 8);

  /** Shows what an opening answered; `after` is given when it follows an update. */
  function present(result: CanonicalProjectActivationResult, after?: UpdateEnd) {
    if (result.status === "active") {
      setSession({ kind: "active", activation: result });
      setView({
        projectId: result.request.projectId,
        name: nameOf(result.request.projectId),
        label: result.access === "read-only" ? "Read-only" : "Read-write",
        mode: "active",
        activationId: result.activationId,
        readOnly: result.access === "read-only",
      });
    } else if (result.status === "safe-mode") {
      setSession({ kind: "none" });
      countAnswer();
      setView({
        projectId: result.request.projectId,
        name: nameOf(result.request.projectId),
        mode: "safe-mode",
        canonical: result.canonicalHealth,
        runtime: result.runtimeHealth,
        updated: after === "upgraded",
      });
    } else {
      // After an update, what the centre knew of the Project is old, and it is not open.
      if (after !== undefined) setView(null);
      setError(
        "diagnostic" in result
          ? `${result.diagnostic.code}: ${result.diagnostic.message}`
          : "This Project is not registered.",
      );
    }
  }

  /** An opening that is no switch answered: the rows learn from it, and the centre shows it. */
  function opened(result: CanonicalProjectActivationResult, after?: UpdateEnd) {
    learn({ kind: "opening", result });
    const { projectId } = result.request;
    // With no saved data of it, what the centre knew of this Project is old.
    if (result.status === "not-registered")
      setView((current) => (current?.projectId === projectId ? null : current));
    present(result, after);
  }

  /** Asks for the switch; the rows learn from its answer, and from a call that failed. */
  async function askSwitch(to: ProjectId, activation: Active, generation: number) {
    const from = activation.request.projectId;
    const learnSwitch = (result: CanonicalProjectSwitchResult | undefined) => {
      if (generation === epoch.current) learn({ kind: "switch", from, to, result });
    };
    try {
      const result = await window.slopstop.switchProject({
        from: { projectId: from, activationId: activation.activationId },
        to: { projectId: to },
      });
      learnSwitch(result);
      return result;
    } catch (cause) {
      learnSwitch(undefined);
      throw cause;
    }
  }

  /** Switches to a Project and answers the target's activation result when one was presented. */
  async function switchTo(
    projectId: ProjectId,
    activation: Active,
    generation: number,
  ): Promise<CanonicalProjectActivationResult | undefined> {
    const result = await askSwitch(projectId, activation, generation);
    if (generation !== epoch.current) return undefined;
    if (result.status === "target-result") {
      const { target } = result;
      if (result.sourceReleased !== false) {
        setSession({ kind: "none" });
        setView(null);
      } else if (target.status === "active" || target.status === "safe-mode") {
        // The open Project is still held, so a target that opened cannot be trusted (D46).
        setError(selectionNotConfirmed);
        return undefined;
      }
      present(target);
      return target;
    }
    if (result.status === "release-failed") {
      setSession({ kind: "release-failed", activation });
      const source = activation.request.projectId;
      countAnswer();
      setView(releaseFailedView({ projectId: source, name: nameOf(source) }, result.diagnostic));
    } else {
      setSession({ kind: "none" });
      setView(null);
      setError(result.diagnostic.message);
    }
    return undefined;
  }

  /** Why a selection step may not start now; `undefined` when it may. */
  function selectBlock(): string | undefined {
    if (!ready) return notReadyWords;
    return selecting.current ? busyAnnouncement : undefined;
  }

  /**
   * Holds the open guard around one selection step for `projectId`: one at a time, and only the
   * current epoch may present its result, report a rejected call, or release the guard.
   */
  async function select(
    kind: Busy,
    projectId: ProjectId,
    step: (generation: number) => Promise<void>,
  ) {
    if (selectBlock() !== undefined) return;
    selecting.current = true;
    setBusy(kind);
    setError(null);
    setView(withoutReleaseReason);
    const generation = epoch.current;
    try {
      await step(generation);
    } catch {
      if (generation === epoch.current) {
        learn({ kind: "not-opened", projectId });
        setSession({ kind: "none" });
        setView(null);
        setError(selectionNotConfirmed);
      }
    } finally {
      if (generation === epoch.current) {
        selecting.current = false;
        setBusy(undefined);
      }
    }
  }

  const open = (projectId: ProjectId, from: "list" | "sheet" | "centre") =>
    select("opening", projectId, async (generation) => {
      sidebar.leaveForWork(from !== "list");
      const result =
        session.kind === "none"
          ? await window.slopstop.activateProject({ projectId })
          : await switchTo(projectId, session.activation, generation);
      if (generation !== epoch.current || result === undefined) return;
      if (session.kind === "none") opened(result);
      if (needsUpgrade(result)) await upgrade.update(projectId, generation);
    });

  /**
   * "Try again" in the centre: the Project opened again, or the whole update again without a new
   * first opening. The focus waits on the heading, and a new failure takes it.
   */
  function tryAgain(projectId: ProjectId, action: CentreAction) {
    const block = selectBlock();
    if (block !== undefined) {
      announce(block);
      return;
    }
    failureTakesFocus.current = true;
    if (action === "open") void open(projectId, "centre");
    else
      void select("updating", projectId, (generation) => {
        sidebar.leaveForWork(true);
        return upgrade.update(projectId, generation);
      });
  }

  const flow = useAddRepository(
    workspaceFlowHost({
      registered: (projectId) => {
        setNewProjectId(projectId);
        void refresh();
      },
      restored: (projectId) => {
        const shown =
          list.status === "listed" &&
          list.projects.some((project) => project.projectId === projectId);
        if (!shown) void refresh();
      },
      open: (projectId) => {
        const block = selectBlock();
        if (block === undefined) void open(projectId, "sheet");
        return block;
      },
      whyNoRow: () => refreshBlock(ready, busy, list) ?? rowNotShown,
      showNote: setNote,
      announce: announceInFlow,
      announceAfterSheet,
      showProjects: () => sidebar.showProjects(),
    }),
    ready,
  );

  /** What a removal proved: the rows, the session and the centre follow it. */
  function settleRemoval(projectId: ProjectId, told: RemovalTold) {
    learn({ kind: "removal", projectId, told });
    setSession((current) => sessionAfterRemoval(current, projectId, told));
    setView((current) => viewAfterRemoval(current, projectId, told));
    if (told.kind === "not-closed" && view?.projectId === projectId) countAnswer();
    // What an opening said before is over: the harness holds no Project now.
    if (told.kind === "closed") setError(null);
  }

  const removal = useRemoveFromList(
    workspaceRemovalHost({
      connection: () => epoch.current,
      settle: settleRemoval,
      visibleOrder: () =>
        list.status === "listed" ? list.projects.map((project) => project.projectId) : [],
      refresh,
      showNote: setNote,
      announce,
      announceAfterSheet,
      showProjects: () => sidebar.showProjects(),
    }),
    ready,
  );

  const sheetShown = flow.screen.kind !== "idle" || removal.screen.kind !== "idle";
  sheetOpen.current = sheetShown;
  const sidebar = useSidebar({
    ready,
    attempt,
    // Open while a Sheet is (its flow hands focus back to a sidebar control) or while no Project is
    // in view; an open that is still waiting counts as one.
    startsOpen: sheetShown || (view === null && busy === undefined),
    view,
    busy,
  });

  /** What the page still says of earlier work goes at the press that starts an add or a removal. */
  function clearForFlow() {
    dropWaitingWords();
    setNote(undefined);
  }

  /** What the row and the centre read of the Project in view: one memory for both. */
  const known = {
    // An update runs only for the Project in view.
    updating: busy === "updating",
    /** The Project that the window can still ask the harness to switch from. */
    switchable: session.kind === "none" ? undefined : session.activation.request.projectId,
    findings,
  };
  const blocked = refreshBlock(ready, busy, list);
  const projectsSidebar = (
    <ProjectsSidebar
      ref={sidebar.projectsRef}
      list={list}
      capability={capability}
      busy={busy !== undefined}
      refresh={{
        blocked: blocked !== undefined,
        run: () => (blocked === undefined ? void refresh() : announce(blocked)),
      }}
      onAdd={() => {
        clearForFlow();
        setSheetSince(lastSequence.current);
        flow.start();
      }}
      rows={{
        inView: view ?? undefined,
        ...known,
        newProjectId,
        disabled: !ready || busy !== undefined,
        busy: busy !== undefined,
        adding: flow.choosing,
        covered: sheetShown,
        stacked,
        onOpen: (project) => void open(project.projectId, "list"),
        onRemove: (project) => {
          if (project.registration === "unbound") return;
          clearForFlow();
          setRemovalSince(lastSequence.current);
          const target = {
            projectId: project.projectId,
            name: project.name,
            // The row's own rule: a name another listed Project has shows the short id.
            shortId:
              list.status === "listed" && sharedNames(list.projects).has(project.name)
                ? project.projectId.slice(0, 8)
                : undefined,
          };
          removal.ask(target, closesFirst(project.projectId, { view, findings }));
        },
        announce,
      }}
    />
  );

  return (
    <>
      <SkipLink onSkip={() => sidebar.show("attention")} />
      <TitleBar projectName={view?.name} onShowProjects={() => sidebar.show("projects")} />
      <ShellFrame
        rail={
          <Rail
            current={sidebar.destination}
            sidebarShown={sidebar.narrow?.shown}
            currentRef={sidebar.railItem}
            onSelect={sidebar.press}
          />
        }
        strip={strip}
        sidebarPlace={sidebar.narrow?.place}
        sidebarRef={sidebar.sidebarRef}
        sidebar={sidebar.destination === "projects" ? projectsSidebar : <AttentionSidebar />}
      >
        <p className={styles["srOnly"]} aria-live="polite">
          {announcement.text}
        </p>
        <p id="ws-progress" className={styles["progress"]} aria-live="polite">
          {progressText[busy ?? "idle"]}
        </p>
        <ConversationMemoryProvider value={conversationMemory}>
          <ReplyStoreProvider value={replyStore}>
            <WorkspaceSection
              flow={flow}
              removal={removal}
              view={view}
              error={error}
              note={note}
              busy={busy !== undefined}
              known={known}
              answer={answer}
              onTry={tryAgain}
            />
          </ReplyStoreProvider>
          <AddRepositorySheet flow={flow} message={announcement} since={sheetSince} />
          <RemovalSheet removal={removal} message={announcement} since={removalSince} />
        </ConversationMemoryProvider>
      </ShellFrame>
    </>
  );
}
