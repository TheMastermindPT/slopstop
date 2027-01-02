import {
  createWindowsObserverApi,
  nativeInteger,
  requireWindowsSuccess,
  type WindowsObserverApi,
  WindowsObserverResources,
} from "../registration/windows-observer-api.js";

/** Control of a process and of everything it starts from now on. */
export type HeldProcessTree = Readonly<{
  /** Ends every process of the tree at once; nothing once the control was given back. */
  terminate(): void;
  /** Gives the control back, which ends whatever is still alive. */
  close(): void;
}>;

/** The right to end a process, to put it into a job and to ask about it. */
const processAccess = 0x0001 | 0x0100 | 0x1000;
const extendedLimits = 9;
const killOnClose = 0x2000;

let sharedApi: WindowsObserverApi | undefined;

/**
 * Puts a running process into a job of its own that Windows ends with its last handle, so the
 * tree does not outlive this harness even when the harness is killed. Throws when any step of it
 * fails: a process without control must not be used.
 */
export function holdWindowsProcessTree(pid: number): HeldProcessTree {
  sharedApi ??= createWindowsObserverApi();
  const api = sharedApi;
  const resources = new WindowsObserverResources(api);
  try {
    const child = resources.ownHandle(api.openProcess(processAccess, 0, pid));
    const job = resources.ownHandle(api.createJob(null, null));
    const limits = Buffer.alloc(144);
    limits.writeUInt32LE(killOnClose, 16);
    requireWindowsSuccess(api, api.setJob(job, extendedLimits, limits, limits.length));
    requireWindowsSuccess(api, api.assignToJob(job, child));
    const member: unknown[] = [0];
    requireWindowsSuccess(api, api.inJob(child, job, member));
    if (nativeInteger(member[0]) !== 1) throw new Error("The process is not in its job.");
    let held = true;
    return {
      terminate: () => {
        if (held) requireWindowsSuccess(api, api.terminateJob(job, 1));
      },
      close: () => {
        if (!held) return;
        held = false;
        resources.close();
      },
    };
  } catch (error) {
    resources.close();
    throw error;
  }
}
