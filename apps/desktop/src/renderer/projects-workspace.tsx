import type {
  CanonicalProjectActivationResult,
  HarnessStatus,
  ProjectId,
} from "@slopstop/protocol";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { AddRepositorySheet } from "./add-repository/flow-view.js";
import { useAddRepository } from "./add-repository/use-add-repository.js";
import { busyAnnouncement } from "./busy-announcement.js";
import {
  ConversationMemoryProvider,
  createConversationMemory,
} from "./conversation/conversation-memory.js";
import { ProjectsSidebar } from "./projects/projects-sidebar.js";
import { type ListState, safeModeLabel, sharedNames } from "./projects-list.js";
import styles from "./projects-workspace.module.css";
import { RemovalSheet } from "./remove-from-list/removal-view.js";
import { useRemoveFromList } from "./remove-from-list/use-remove-from-list.js";
import { updatingText } from "./safe-mode-view.js";
import type { SheetMessage } from "./sheet/sheet.js";
import { AttentionSidebar } from "./shell/attention-sidebar.js";
import { attentionHeadingId, projectsHeadingId, workHeadingId } from "./shell/focus-headings.js";
import { type Destination, Rail } from "./shell/rail.js";
import { ShellFrame } from "./shell/shell-frame.js";
import { SkipLink } from "./shell/skip-link.js";
import { TitleBar } from "./shell/title-bar.js";
import { useZoneKeys } from "./shell/use-zone-keys.js";
import { type Busy, needsUpgrade, useProjectUpgrade } from "./use-project-upgrade.js";
import {
  rememberNames,
  useRegistrationCapability,
  workspaceFlowHost,
  workspaceRemovalHost,
} from "./workspace-hooks.js";
import { type View, WorkspaceSection } from "./workspace-view.js";
import "./legacy-shell.css";

type Active = Extract<CanonicalProjectActivationResult, { status: "active" }>;
const progressText = { opening: "Opening Project…", updating: updatingText, idle: "" };
/** What the centre says when it cannot tell which Project the harness holds open. */
const selectionNotConfirmed =
  "Project selection could not be confirmed. Refresh the connection before trying again.";
type Session =
  | { kind: "none" }
  | { kind: "active"; activation: Active }
  | { kind: "release-failed"; activation: Active };

/**
 * Why a user's button (Refresh, or the read-failure notice's) may not start a list read now, first
 * match wins; `undefined` when it may. The workspace's own re-reads are not under this rule: only a
 * harness that is not ready stops them.
 */
function refreshBlock(ready: boolean, busy: Busy, list: ListState): string | undefined {
  if (busy !== undefined) return busyAnnouncement;
  if (!ready) return "Connect to the harness to read saved Projects.";
  if (list.status === "loading") return "Loading saved Projects…";
  return undefined;
}

/** The view once a new selection starts: an earlier failed release keeps no reason (D44). */
function withoutReleaseReason(view: View): View {
  return view?.mode === "release-failed" ? { ...view, diagnostic: undefined } : view;
}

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
  const [session, setSession] = useState<Session>({ kind: "none" });
  const [view, setView] = useState<View>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<Busy>(undefined);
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
  /** Whether the add Sheet is open, for an announcement made outside a render. */
  const sheetOpen = useRef(false);
  const say = useCallback((text: string, fromFlow: boolean) => {
    lastSequence.current += 1;
    const sequence = lastSequence.current;
    setAnnouncement({ sequence, text });
    if (!fromFlow && !sheetOpen.current) setSheetSince(sequence);
  }, []);
  const announce = useCallback((text: string) => say(text, false), [say]);
  const announceInFlow = useCallback((text: string) => say(text, true), [say]);
  const names = useRef(new Map<ProjectId, string>());
  const [newProjectId, setNewProjectId] = useState<ProjectId | undefined>(undefined);
  const [destination, setDestination] = useState<Destination>("projects");
  const projectsSidebarRef = useRef<HTMLElement>(null);
  /** Where the Projects sidebar was scrolled to when it last left. */
  const projectsScroll = useRef(0);
  useZoneKeys();
  // A Project in view that leaves the list (removed from it) closes the view and leaves the bar.
  useEffect(() => {
    if (view === null || list.status !== "listed") return;
    if (!list.projects.some((project) => project.projectId === view.projectId)) setView(null);
  }, [list, view]);
  const epoch = useRef(0);
  const request = useRef(0);
  const selecting = useRef(false);
  const upgrade = useProjectUpgrade({
    isCurrent: (generation) => generation === epoch.current,
    setBusy,
    present,
    refresh: () => void refresh(),
    notRegistered: () => setError("This Project is not registered."),
  });
  const clearProblem = upgrade.clear;
  const refresh = useCallback(async () => {
    if (!ready) return;
    clearProblem();
    const current = ++request.current;
    const generation = epoch.current;
    setList({ status: "loading" });
    try {
      const result = await window.slopstop.listProjects();
      rememberNames(names.current, result);
      if (generation === epoch.current && current === request.current) setList(result);
    } catch {
      if (generation === epoch.current && current === request.current)
        setList({ status: "broken", code: "PROJECT_LIST_TRANSPORT_FAILED" });
    }
  }, [ready, clearProblem]);
  useEffect(() => {
    epoch.current += 1;
    conversationMemory.newEpoch();
    selecting.current = false;
    setBusy(undefined);
    setSession({ kind: "none" });
    setView(null);
    setError(null);
    clearProblem();
    if (ready) void refresh();
    else setList({ status: "idle" });
    return () => {
      epoch.current += 1;
      request.current += 1;
    };
  }, [ready, attempt, refresh, clearProblem, conversationMemory]);

  const nameOf = (projectId: ProjectId) => names.current.get(projectId) ?? projectId.slice(0, 8);

  function present(result: CanonicalProjectActivationResult) {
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
      setView({
        projectId: result.request.projectId,
        name: nameOf(result.request.projectId),
        label: safeModeLabel(result.canonicalHealth.status, result.runtimeHealth.status),
        mode: "safe-mode",
        canonical: result.canonicalHealth,
        runtime: result.runtimeHealth,
      });
    } else {
      setError(
        "diagnostic" in result
          ? `${result.diagnostic.code}: ${result.diagnostic.message}`
          : "This Project is not registered.",
      );
    }
  }

  /** Switches to a Project and answers the target's activation result when one was presented. */
  async function switchTo(
    projectId: ProjectId,
    activation: Active,
    generation: number,
  ): Promise<CanonicalProjectActivationResult | undefined> {
    const result = await window.slopstop.switchProject({
      from: {
        projectId: activation.request.projectId,
        activationId: activation.activationId,
      },
      to: { projectId },
    });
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
      setView({
        projectId: activation.request.projectId,
        name: nameOf(activation.request.projectId),
        label: "Release failed — writes unavailable",
        mode: "release-failed",
        diagnostic: result.diagnostic,
      });
    } else {
      setSession({ kind: "none" });
      setView(null);
      setError(result.diagnostic.message);
    }
    return undefined;
  }

  /**
   * Holds the open guard around one selection step: one at a time, and only the current epoch
   * may present its result, report a rejected call, or release the guard.
   */
  async function select(kind: Busy, step: (generation: number) => Promise<void>) {
    if (!ready || selecting.current) return;
    selecting.current = true;
    setBusy(kind);
    setError(null);
    setView(withoutReleaseReason);
    upgrade.clear();
    const generation = epoch.current;
    try {
      await step(generation);
    } catch {
      if (generation === epoch.current) {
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

  const open = (projectId: ProjectId) =>
    select("opening", async (generation) => {
      const opened =
        session.kind === "none"
          ? await window.slopstop.activateProject({ projectId })
          : await switchTo(projectId, session.activation, generation);
      if (generation !== epoch.current || opened === undefined) return;
      if (session.kind === "none") present(opened);
      if (needsUpgrade(opened)) await upgrade.update(projectId, generation);
    });

  /** "Try again": the whole upgrade again, without a new first activation. */
  function retryUpgrade(projectId: ProjectId) {
    document.getElementById(workHeadingId)?.focus();
    void select("updating", (generation) => upgrade.update(projectId, generation));
  }

  const flow = useAddRepository(
    workspaceFlowHost({
      registered: (projectId) => {
        setNewProjectId(projectId);
        void refresh();
      },
      restored: () => void refresh(),
      open: (projectId) => void open(projectId),
      announce: announceInFlow,
      showProjects,
    }),
    ready,
  );
  sheetOpen.current = flow.screen.kind !== "idle";

  const removal = useRemoveFromList(
    workspaceRemovalHost({
      visibleOrder: () =>
        list.status === "listed" ? list.projects.map((project) => project.projectId) : [],
      refresh,
      announce,
      showProjects,
    }),
    ready,
  );

  /** Makes Projects current at once, for a flow that hands focus back to the Projects sidebar. */
  function showProjects() {
    flushSync(() => setDestination("projects"));
  }

  /**
   * Puts `next`'s sidebar in the one sidebar place and moves focus to its heading. The Projects
   * sidebar's scroll position is read as it leaves (never while it is absent) and set back when it
   * returns, after its heading took focus: that focus scrolls the list to the top (D17). A flow's
   * hand-back (`showProjects`) sets nothing back: the control it focuses scrolls itself into view.
   */
  function selectDestination(next: Destination) {
    const leaving = destination === "projects" && next !== "projects";
    const returning = destination !== "projects" && next === "projects";
    if (leaving) projectsScroll.current = projectsSidebarRef.current?.scrollTop ?? 0;
    flushSync(() => setDestination(next));
    document.getElementById(next === "projects" ? projectsHeadingId : attentionHeadingId)?.focus();
    if (returning && projectsSidebarRef.current !== null)
      projectsSidebarRef.current.scrollTop = projectsScroll.current;
  }

  const blocked = refreshBlock(ready, busy, list);
  const projectsSidebar = (
    <ProjectsSidebar
      ref={projectsSidebarRef}
      list={list}
      capability={capability}
      busy={busy !== undefined}
      refresh={{
        blocked: blocked !== undefined,
        run: () => (blocked === undefined ? void refresh() : announce(blocked)),
      }}
      onAdd={() => {
        setSheetSince(lastSequence.current);
        upgrade.clear();
        flow.start();
      }}
      rows={{
        inView: view ?? undefined,
        newProjectId,
        disabled: !ready || busy !== undefined,
        busy: busy !== undefined,
        adding: flow.choosing,
        onOpen: (project) => void open(project.projectId),
        onRemove: (project) => {
          if (project.registration === "unbound") return;
          upgrade.clear();
          setRemovalSince(lastSequence.current);
          removal.ask({
            projectId: project.projectId,
            name: project.name,
            // The row's own rule: a name another listed Project has shows the short id.
            shortId:
              list.status === "listed" && sharedNames(list.projects).has(project.name)
                ? project.projectId.slice(0, 8)
                : undefined,
          });
        },
        announce,
      }}
    />
  );

  return (
    <>
      <SkipLink onSkip={() => selectDestination("attention")} />
      <TitleBar projectName={view?.name} onShowProjects={() => selectDestination("projects")} />
      <ShellFrame
        rail={<Rail current={destination} onSelect={selectDestination} />}
        strip={strip}
        sidebar={destination === "projects" ? projectsSidebar : <AttentionSidebar />}
        workClassName={styles["shell"]}
      >
        <p className={styles["srOnly"]} aria-live="polite">
          {announcement.text}
        </p>
        <p id="ws-progress" className={styles["progress"]} aria-live="polite">
          {progressText[busy ?? "idle"]}
        </p>
        <ConversationMemoryProvider value={conversationMemory}>
          <WorkspaceSection
            flow={flow}
            removal={removal}
            view={view}
            error={error}
            busy={busy !== undefined}
            updating={busy === "updating"}
            problem={upgrade.problem}
            onRetry={retryUpgrade}
          />
        </ConversationMemoryProvider>
        <AddRepositorySheet flow={flow} message={announcement} since={sheetSince} />
        <RemovalSheet removal={removal} message={announcement} since={removalSince} />
      </ShellFrame>
    </>
  );
}
