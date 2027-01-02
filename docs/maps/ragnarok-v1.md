# Ragnarok v1 Roadmap

Goal: one developer asks for a change in a real local repository, sees what each agent does, checks the proof, and accepts or rejects the result. v1 is for Pedro and possibly one tester.

This map owns the order and the status of the work. Detail and sources up to 2026-11-15 stay in `.rpiv/artifacts/research/2026-10-10_pending-work-roadmap.md` (called "the old roadmap" here). Agreeing on this order authorizes no code. Phases p4 to p12 keep the order of the old roadmap and are provisional: they are reviewed after p3 is in real use.

Rules that hold in every phase:

- A screen is built in the phase that gives it real data. No screen ships on example data.
- Accessibility is an acceptance criterion of every slice.
- "Small" never removes isolation, user approval or proof run by the app.
- Only trusted repositories are opened until the isolation work (#111) is done.

## p0: Local base and the new window

- **Outcome:** The app registers a repository, stores its Project safely, saves and reopens messages without a model, and runs in the new title bar, rail and sidebar. Accepted. The window work reached `main` with p1.
- **Effort:** unknown

## p1: Startup and Projects

- **Outcome:** A person adds, opens and removes Projects in the new look at every supported window size, and the old shell styles are gone. The result is on `main`.
- **On `main` (2026-12-31):** pull request #154, merge commit `854b2a9`, with CI green before and after the merge.
- **Validated and accepted (Pedro, 2026-12-31):** at commit `1e988b4`, with the full suite, the mutation run and the NVDA run. Before other people use the app, a harness that stays ready and never answers must not leave a step with no exit.
- **Still to set up:** The mutation command in the Odin settings, with a mutation configuration that isolates each test file. The default one gives invalid renderer scores. The full-suite command is set.
- **Optional items (not blocking close):** The folder path in the Projects list (sp-s4c). A protocol rule against an unreleased source with a new target. The note's left edge against the conversation column. The small space left at 200% in the smallest window.
- **Effort:** unknown

## p2: Talk to a Project

- **Outcome:** In the real app, a person writes to a Project, receives a real streamed reply through their own Claude subscription, can stop it, sees a failure as a failure, and finds the conversation after a restart.
- **Scope:** Subscription mode only, one default model. The only setup step is connecting the subscription; the full first-use sequence is in p11. This is the small part of the old phase C2 and needs the storage upgrade that also carries #93 (a neutral name for the runtime database, no Mastra field).
- **Decided (Pedro, 2026-12-23):**
  - Execution owns the session of a reply, with one reduced record per attempt (#136; ADRs 0008, 0009 and 0013). A p2 turn is an ordinary Conversation turn.
  - The reply knows the conversation and the Project name, and the window says that the code was not read.
  - The text of a stopped or failed reply stays, marked as such.
  - Closing the window during a reply asks first. If Windows shuts down, the reply stops and its text is kept.
  - After a Project switch the reply finishes in the background, for at most 5 minutes. Until p2-s4 it is stopped and its text is kept.
  - The model is exactly Opus 5.6. The last plan usage seen is shown after each reply.
  - Each message goes with the most recent earlier messages and replies, whole, up to 128 KiB of text (2026-12-31).
  - The question on closing during a reply, and Windows shutdown, are a small slice of their own, p2-s2b, right after the first real reply (2026-12-31). Until then, closing stops the reply without asking and keeps its text.
- **Moved to p4:** Per-message model choice, branching, Context proposals, the full usage meter and API mode.
- **Building:** p2-s1 was accepted on 2026-12-31 at `0eb567d` (local); each later slice is designed after the one before it is accepted. The clearer Projects list is a small separate part, from Pedro's own use of the app: short plain words for each state, and Remove also for the open Project, so the last one can leave the list. Its words were accepted on 2026-12-31 at `67e3d52`, and Remove for the open Project on 2027-01-01 at `dd7aeb7`; both are merged at `75da544`.
- **Plain notices (2027-01-01):** a second small part from Pedro's own use of the app. Part 1: few words in each row, with the solution on demand, and one clear sign, one title and one sentence for a Project that does not open normally. The solution opens beside the row, because under it the rows below moved and a press could open the wrong Project. Part 1 was accepted on 2027-01-02 at `7a56d8d` and is merged at `5dadbce` (local). Part 2: the notices of the app itself, the notes, the error line and the references; not designed yet.
- **First real reply:** p2-s2 was accepted on 2027-01-02 at `4507bc3`. The real Claude answered in the app, was stopped half-way with its text kept, and both replies were there after a restart. Accepted without proof: two tests of earlier parts that Odin could not prove. Carried over: the mutation run of the window files goes with the reply dock.
- **Reply dock (Pedro, 2027-01-02):** the state of the last reply leaves the conversation and stands at the top of the message field, with its buttons and its Details. It replaces the look that p2-s2 shipped with. Before its contract, Pedro tries a rough running version outside the repository; nothing of it is copied into the app.
- **Plan limits always in view (Pedro, 2027-01-02):** the five-hour and weekly use can be seen without opening Settings. p2-s3 builds the small form, with the time of the last reading; the full meters stay in p4. The place is not chosen yet: beside the message field, or in the app's frame.
- **Small gaps to close on the way:** removing the open Project stops a running reply without saying so (p2-s2b). In the development build, zooming in by keyboard and the numpad zoom keys do nothing; the packaged app handles these keys itself and is still to be tried again on a real keyboard.
- **Still to measure in a longer real conversation (2027-01-02):** how much of the five-hour and weekly plan limits a reply uses, and how the same work compares in the normal Claude Code terminal. Ragnarok starts Claude with `claude -p`, and several users measured about twice the five-hour use that way for the same tokens (anthropics/claude-code#97074, open; not confirmed by Anthropic). The label that names the app to Claude stays unchanged until it is clear that changing it is allowed.
- **Effort:** unknown

## p3: First complete loop

- **Outcome:** In one of their real repositories, a person asks for one small change, approves the plan, watches one agent work in an isolated copy, can stop it, sees the result of one required check run by the app, reads the diff, and accepts and applies it. A missing or broken check is never shown as passed. The phase closes after real use and Pedro's verdict on what to keep or change.
- **Scope:** One Strand, one Waypoint, one agent, one required check. Plain views for the Run and its review. Attention gets its first real items: approvals, questions and failures. No map, parallel agents, Board or Memory.
- **Open decisions:** Which records of ADRs 0007 to 0015 land now, and which wait. Whether the Forger takes part when there is one agent. Whether the storage journal (#92) comes before this phase's storage upgrade. How the user fixes the required check. The minimum Frame needed to accept a Strand and a Waypoint.
- **Input:** Pedro's answers to the core walkthrough (2026-12-10), not yet in the ADRs: one "Accept and apply" button that writes three records in order; the Forger asks the user, Workers never do; a required check with no result is run again, never accepted; "Approve and start" is one click with two records; a retry continues from the earlier files unless there is a good reason to restart; the status words Ready, Waits for and Integrated, shown here as plain text because the map arrives in p5.
- **Storage cleanup in this phase's upgrade (Pedro, 2026-12-31):** remove the second database of each Project (`runtime.db`), unless something really uses it by then. Today it holds only its own metadata and identity. It also reaches the protocol, the Project list and the installation registry.
- **Safe removal of the isolated copy (Pedro, 2027-01-02):** removing it never deletes a file outside it. On Windows a folder link (an NTFS junction, which npm makes for workspace packages) can lead the removal out of the copy; a Cloudroom user reported files lost this way (davidondrej/cloudroom#260), both with `git worktree remove --force` and with Node's recursive delete. The design of p3 proves the removal with such links inside the copy.
- **Trigger to detail:** p2 is in real use.
- **Effort:** unknown

## p4: Full Conversation

- **Outcome:** A person chooses the model per message, branches a conversation, accepts proposed context, sees plan usage, and finds any earlier conversation again.
- **Open decisions:** Several free conversations per Project (changes PRODUCT.md) and the session switcher. Whether p5's Waypoint conversations need them first (marked `unsure` in the map). Whether v1 works with more than one provider (one discover session covers it).
- **Optional items (not blocking close):** Read-only access to the repository's code in Conversation; it changes ADR 0009 and can reuse the read control built in p3. API mode. It needs API credits for a real test and must be done before p12 closes.
- **Trigger to detail:** The review after p3.
- **Effort:** unknown

## p5: Frame and the real map

- **Outcome:** A person plans work in Conversation, accepts it, and sees and opens the real Strands, Waypoints, relationships and decisions on the map.
- **Starts with:** The storage journal (#92), if p3 did not need it earlier.
- **Includes:** The Decisions page, Files and previews, and Waypoint conversations (ADR 0022).
- **Optional items (not blocking close):** The opt-in Foundation quiz (#104).
- **Trigger to detail:** The review after p3.
- **Effort:** unknown

## p6: Board

- **Outcome:** A person sees what real Waypoints and Runs report, and keeps their read position after a restart.
- **Trigger to detail:** p5 gives the Board real sources.
- **Effort:** unknown

## p7: Several agents under supervision

- **Outcome:** A person approves and supervises several agents in parallel, with visible budgets, pauses and dialogue, and recovers after an interruption.
- **Starts with:** Role profiles (#128).
- **Includes:** The rest of #114, the agent dialogue design (#99, both phases), the Supervisor budget, and Windows notifications and sounds (DESIGN.md).
- **Ideas to weigh in its design (Pedro, 2027-01-02), from the Director in Cloudroom (davidondrej/cloudroom):** an agent that reads stopped conversations and sends the next step when it is obvious. To take: it proposes before it acts; each correction becomes a lesson that keeps the person's exact words apart from the agent's reading of them, with a scope, and can be paused; a log says what it did or left, and why; nothing runs when nothing changed. To do differently: the app enforces the limits, not only the agent's instructions, and the person gives autonomy for each kind of action, not after a number of turns.
- **Trigger to detail:** The review after p3.
- **Effort:** unknown

## p8: Full proof, findings and integration

- **Outcome:** A problem found in validation is fixed by one agent and checked again by another, and only the exact reviewed change is applied.
- **Includes:** #115, commits with decision and Run trailers, and the working method inside Ragnarok (#100).
- **Open decisions:** #100 was written for rpiv; Odin is now the method model.
- **Trigger to detail:** The review after p3.
- **Effort:** unknown

## p9: Verified Memory and language help

- **Outcome:** A person accepts a fact with its proof, agents reuse it, and the app marks it stale when the proof no longer holds. Agents can query TypeScript diagnostics and references.
- **Includes:** #116. Live debugging stays after v1.
- **Trigger to detail:** The review after p3.
- **Effort:** unknown

## p10: Data care and Settings

- **Outcome:** A person backs up, restores, exports, archives and deletes Project data without risk to the repository, and changes every v1 setting in the app.
- **Includes:** #118, the rest of #117, and Diagnostics. Each earlier phase ships the few settings it needs.
- **Trigger to detail:** The review after p3.
- **Effort:** unknown

## p11: Install as Ragnarok

- **Outcome:** A tester installs the app as Ragnarok, keeps existing data, and chooses whether error reports are sent.
- **Includes:** #113: the visible rename, a licence check before the first installer, a simple unsigned installer, consent-gated Sentry, the bundled-tool update control, the full first-use sequence (DESIGN.md) and the startup animation on first install and on every launch.
- **Open decisions:** When to buy the paid Rive plan. The animation's export needs it.
- **Trigger to detail:** The review after p3.
- **Effort:** unknown

## p12: v1 acceptance

- **Outcome:** The v1 proof scenario passes, Pedro uses the app for several weeks, and the comparison with the manual way of working is done.
- **Includes:** #120, #122, #124, #125 and API mode if p4 left it open.
- **Trigger to detail:** p1 to p11 are closed.
- **Effort:** unknown

## Work Without a Phase

None of this blocks a phase by itself. Each item is taken up with Pedro's yes.

- **Reliability and tests:** #95, #97, #131, #132, #134, #135, #137, #138, #139, #140, #141, #144, #147, #149, #150, #151, #152, #153.
- **Effect migration, part B (#123):** the existing SQL code. It was planned right after C2. Its new place is decided in the review after p3.
- **Optional, after p3: compare Ragnarok on coding benchmarks.** The same model, tasks and limits in Claude Code alone, Ragnarok with one agent and, once p7 is done, Ragnarok with several. It starts with 20 to 30 of our own solved tasks, each run several times, and measures passed tests, cost, time and how often a person had to step in. A sample of SWE-bench Pro or Verified follows only if the difference is clear. It needs a run without a window, automatic approvals only inside an isolated benchmark environment, and a check that the subscription's terms and limits allow it. To weigh in the design of p3: a loop that does not depend on the window, and cost and time recorded from the start.
- **Optional, after p2: one source for the database structure.** Today the structure is written in the Drizzle schema and again by hand, with an SQL reader of our own to compare them (about 3300 lines). Instead, build an empty database from the same migrations and compare what SQLite reports for both. To prove first: really old Projects, created and upgraded, still compare equal. The handwritten list may stay as a test, because it catches a wrong migration.
- **Other platforms and registration:** #112, #143.
- **Before untrusted repositories or a public release:** #111.
- **After v1:** #103 (licensing and monetization), code signing and automatic updates.
- **Registers and rules:** #126, #127. Open visual choices: #121.
- **Repository care:** one mutation configuration per app; archive the evidence of closed slices.
- **To check on GitHub:** #106 is open although the old roadmap records C1 as done.

## Decision History

- **2027-01-02, the reply dock is a slice of its own after the first real reply (Pedro):** the look was chosen when p2-s2 was already tested. Rejected: changing it inside p2-s2, which would hold back the first real reply for a change of look only.
- **2027-01-01, the moving rows are fixed in part 1 of the plain notices (Pedro):** the window tests showed that a press could open the Project after the one aimed at. Rejected: changing only the test and fixing the rows in part 2, which would also hold back the first real reply.
- **2026-12-31, the second database leaves in p3, not in p2-s1 (Pedro):** nothing uses it, but removing it now widens a slice that is almost built and delays the first real reply. p3 needs a storage upgrade anyway, so waiting costs no extra upgrade. This changes the choice of 2026-11-18 to keep it under a neutral name.
- **2026-12-23, p2 in four slices, storage first (Pedro):** the neutral database name (#93) must travel in the first p2 storage upgrade, and together with the first reply that made one slice too large. Rejected: the reply first and #93 later (a second migration only for the name).
- **2026-12-23, same phase order, real dependencies (Pedro):** the phases keep their order. Each dependency now says what it needs, and a phase no longer waits for the one before it only because it comes next. The p2 decisions start beside the end of p1. Rejected: waiting for p1 to close before any p2 decision (the p2 decisions need no code from p1's last fixes); bringing p1 to `main` before its last three items (known gaps would reach `main`).
- **2026-12-14, this order (Pedro):** after p1, a small real conversation and then one complete loop with one agent. Reason: the core of the product had not been used in a real Project and the old order reached it only in its phase 9. The conversation comes first because it tests the Claude connection before an agent changes files. Rejected: the loop first with a simple form (joins all the risks in one phase and the form is probably thrown away); the old order (the core is tried after most of the product is built).
- **2026-12-14, both billing modes together:** this order replaces the choice of 2026-10-10 to deliver subscription and API modes in C2. The old reason was to have both options from the first version with a model. Both modes stay in v1.
- **2026-12-14, example-data screens:** the remaining port slices no longer ship as example-data screens ahead of their data. Reason: they do not bring the first complete loop closer.
- **2026-12-14, startup animation stays required (Pedro):** the first version of this map wrongly made it optional. The decision of 2026-10-09 holds: it plays on first install and on every launch.
- **2026-12-14, places for work the first version left out (Pedro):** first Attention items in p3, notifications and sounds in p7, the full first-use sequence in p11.
- **2026-11-18, interface before the model (Pedro):** kept as the old roadmap ordered it. There was no technical dependency. The reason for the original order is not documented.
- **2026-11-18, #93 inside the first model phase (Pedro):** the storage upgrade cost is paid once.
- **2026-10-16, SQL part of #123 after C2 (Pedro):** see decisions log §102 and §103.
- **2026-10-11, Anthropic client for API mode, no Mastra (Pedro):** decisions log §55.
- **2026-10-10, v1 scope (Pedro):** `.rpiv/artifacts/discover/2026-10-10_00-59-10_v1-scope-deferred-decisions.md`. It holds the reasons for Sentry, the visible rename, the installer, the dialogue limits, the update control and the deferred isolation work.
- **Foundations before the model:** streaming and cancellation need the Effect runtime work, which is done.
- **#92 before the map:** later storage upgrades would otherwise depend on the temporary upgrade marker.
- **Board after the map (2026-09-12, Pedro):** a real Waypoint needs an accepted Strand (ADR 0006), and the Board needs real sources.
- **#100 with p8:** its review rounds need Findings.
- **Reason not documented:** role profiles first in p7; Memory after p8; storage care before packaging.

```odin-map
{
  "schema_version": 1,
  "effort": "ragnarok-v1",
  "title": "Ragnarok v1 Roadmap",
  "updated": "2027-01-02T15:57:13Z",
  "items": [
    { "id": "p0", "title": "Local base and the new window", "kind": "epic", "status": "done", "depends_on": [] },
    { "id": "p1-projects-flows", "title": "Projects list, add, removal and safe mode (sp-s1 to sp-s5b)", "kind": "slice", "status": "done", "depends_on": ["p0"], "needs": {"p0": "the new title bar, rail and sidebar the Projects views are drawn in"} },
    { "id": "p1-narrow-window", "title": "Sidebar in a narrow window (sp-s6)", "kind": "slice", "status": "done", "depends_on": ["p1-projects-flows"], "needs": {"p1-projects-flows": "the Projects sidebar that has to fit a narrow window"} },
    { "id": "p1-narrow-look", "title": "Look of the narrow sidebar (sp-s6b)", "kind": "slice", "status": "done", "depends_on": ["p1-narrow-window"], "needs": {"p1-narrow-window": "the overlay behavior this look is applied to"} },
    { "id": "p1-legacy-out", "title": "Remove the old shell styles (sp-s7)", "kind": "slice", "status": "done", "depends_on": ["p1-narrow-look"], "needs": {"p1-narrow-look": "every view has its own styles before the old ones are removed"} },
    { "id": "p1-safe-mode-fit", "title": "Safe-mode card texts fit at 200% zoom (sp-s5c)", "kind": "slice", "status": "done", "depends_on": ["p1-legacy-out"], "needs": {"p1-legacy-out": "built on the accepted sp-s7 commit bc25767"} },
    { "id": "p1-test-gaps", "title": "Tests for the gaps the mutation run found", "kind": "slice", "status": "done", "depends_on": ["p1-legacy-out"], "needs": {"p1-legacy-out": "the gaps were measured on the sp-s7 commit bc25767"} },
    { "id": "p1-spoken-notices", "title": "Prove and fix the cancel and removal notices NVDA does not read", "kind": "slice", "status": "done", "depends_on": ["p1-legacy-out"], "needs": {"p1-legacy-out": "both NVDA runs were made on the sp-s7 commit bc25767"} },
    { "id": "p1-stale-note", "title": "Show only the note of the latest add or removal (sp-s10)", "kind": "slice", "status": "done", "depends_on": ["p1-spoken-notices"], "needs": {"p1-spoken-notices": "built on the accepted sp-s9 commit b1c0c06"} },
    { "id": "p1-validate", "title": "Validate the whole feature and run the deep gate", "kind": "task", "status": "done", "depends_on": ["p1-safe-mode-fit", "p1-test-gaps", "p1-spoken-notices", "p1-stale-note"], "needs": {"p1-stale-note": "validation judges the final code", "p1-safe-mode-fit": "validation judges the final code", "p1-test-gaps": "validation and the final mutation run judge the final tests", "p1-spoken-notices": "validation judges the final code, and accessibility is an acceptance criterion"} },
    { "id": "p1-integrate", "title": "Bring the window and Projects work to main", "kind": "task", "status": "done", "depends_on": ["p1-validate"], "needs": {"p1-validate": "only validated work goes to main"}, "owner": "human" },
    { "id": "p1", "title": "Startup and Projects", "kind": "epic", "status": "done", "depends_on": ["p1-projects-flows", "p1-narrow-window", "p1-narrow-look", "p1-legacy-out", "p1-safe-mode-fit", "p1-test-gaps", "p1-spoken-notices", "p1-stale-note", "p1-validate", "p1-integrate"] },
    { "id": "p2-decide", "title": "Decide how a Project session is launched and what the reply knows (#136), then design p2", "kind": "task", "status": "done", "depends_on": [] },
    { "id": "p2-s1", "title": "Store replies and give the runtime database a neutral name (#93)", "kind": "slice", "status": "done", "depends_on": ["p2-decide", "p1-integrate"], "needs": {"p2-decide": "the approved contract and the owner of a reply", "p1-integrate": "the storage upgrade is built on the code that reaches main in p1"} },
    { "id": "p2-list-clarity", "title": "Clear words in the Projects list, and remove the open Project", "kind": "slice", "status": "done", "depends_on": ["p1"], "needs": {"p1": "the Projects list and the removal it changes"} },
    { "id": "p2-notices-s1", "title": "Plain notices, part 1: short words in the list and one clear sign in the centre", "kind": "slice", "status": "done", "depends_on": ["p2-list-clarity"], "needs": {"p2-list-clarity": "the row states and the removal whose words it shortens"} },
    { "id": "p2-notices-s2", "title": "Plain notices, part 2: the app's own notices, the notes, the error line and the references", "kind": "slice", "status": "todo", "depends_on": ["p2-notices-s1"], "needs": {"p2-notices-s1": "the sign and the words the other notices follow"} },
    { "id": "p2-s2", "title": "First real reply: stream and stop", "kind": "slice", "status": "done", "depends_on": ["p2-s1", "p2-list-clarity", "p2-notices-s1"], "needs": {"p2-s1": "the table that stores the start and the end of a reply", "p2-list-clarity": "both change the Projects view; its design can start before, its build cannot", "p2-notices-s1": "the sign for a failed reply, and the same views; only its window part waits"} },
    { "id": "p2-reply-dock", "title": "Reply dock: the state of the last reply at the top of the message field", "kind": "slice", "status": "todo", "depends_on": ["p2-s2"], "needs": {"p2-s2": "the reply states and the message field it changes"} },
    { "id": "p2-s2b", "title": "Ask on closing during a reply or removing its Project, and keep its text when Windows shuts down", "kind": "slice", "status": "todo", "depends_on": ["p2-s2"], "needs": {"p2-s2": "a running reply to ask about"} },
    { "id": "p2-s3", "title": "Say why a reply failed, help with sign-in, keep the plan limits in view", "kind": "slice", "status": "todo", "depends_on": ["p2-s2", "p2-reply-dock", "p2-s2b"], "needs": {"p2-s2": "a real session whose failures and usage can be read", "p2-reply-dock": "the place where a failure and its reason are shown", "p2-s2b": "the approved order: closing comes before the reasons of a failure"} },
    { "id": "p2-s4", "title": "Finish a reply in the background after a Project switch", "kind": "slice", "status": "todo", "depends_on": ["p2-s2"], "needs": {"p2-s2": "a running reply to keep alive"} },
    { "id": "p2", "title": "Talk to a Project", "kind": "epic", "status": "doing", "depends_on": ["p2-decide", "p2-s1", "p2-list-clarity", "p2-notices-s1", "p2-notices-s2", "p2-s2", "p2-reply-dock", "p2-s2b", "p2-s3", "p2-s4"] },
    { "id": "p3", "title": "First complete loop", "kind": "epic", "status": "todo", "depends_on": ["p2"], "needs": {"p2": "a Claude session that streams, stops and fails visibly, tried before an agent changes files"} },
    { "id": "p4", "title": "Full Conversation", "kind": "epic", "status": "todo", "depends_on": ["p3"], "needs": {"p3": "the review after p3 in real use decides what this phase contains"} },
    { "id": "p5", "title": "Frame and the real map", "kind": "epic", "status": "todo", "depends_on": ["p3", "p4"], "needs": {"p3": "the first accepted Strand and Waypoint records and a real Run to show", "p4": "unsure: Waypoint conversations may need p4's several conversations per Project"} },
    { "id": "p6", "title": "Board", "kind": "epic", "status": "todo", "depends_on": ["p5"], "needs": {"p5": "accepted Strands and real Waypoints as Board sources (ADR 0006)"} },
    { "id": "p7", "title": "Several agents under supervision", "kind": "epic", "status": "todo", "depends_on": ["p5"], "needs": {"p5": "several accepted Waypoints to divide between agents (#99)"} },
    { "id": "p8", "title": "Full proof, findings and integration", "kind": "epic", "status": "todo", "depends_on": ["p7"], "needs": {"p7": "one agent fixes and another checks; #115 is blocked by #114"} },
    { "id": "p9", "title": "Verified Memory and language help", "kind": "epic", "status": "todo", "depends_on": ["p8"], "needs": {"p8": "accepted Evidence behind each fact; #116 is blocked by #114 and #115"} },
    { "id": "p10", "title": "Data care and Settings", "kind": "epic", "status": "todo", "depends_on": ["p7", "p9"], "needs": {"p7": "the role and Supervisor budget settings that #117 lists, and the storage journal (#92, blocks #118) that p5 brings before it", "p9": "unsure: backup, export and delete may have to cover the Memory data too"} },
    { "id": "p11", "title": "Install as Ragnarok", "kind": "epic", "status": "todo", "depends_on": ["p2", "p10"], "needs": {"p2": "the subscription connection inside the first-use sequence", "p10": "unsure: the reinstall and recovery proof (#113) may need backup and restore"} },
    { "id": "p12", "title": "v1 acceptance", "kind": "epic", "status": "todo", "depends_on": ["p4", "p6", "p9", "p10", "p11"], "needs": {"p4": "v1 acceptance uses the full Conversation", "p6": "v1 acceptance uses the Board", "p9": "v1 acceptance uses verified Memory, with the findings and integration of p8", "p10": "v1 acceptance uses data care and Settings", "p11": "v1 acceptance runs on the installed app"} }
  ]
}
```
