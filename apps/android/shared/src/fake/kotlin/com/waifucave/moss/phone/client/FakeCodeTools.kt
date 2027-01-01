package com.waifucave.moss.phone.client

import com.waifucave.moss.phone.model.*

class FakeCodeTools : CodeTools {
    val resent = mutableListOf<String>()
    override suspend fun resend(id: String): Long { resent += id; return 100L + resent.size }
    var createInLibrary: (String, NewLibraryFile) -> CreatedFile = { _, _ -> error("Library unavailable") }
    override suspend fun createFile(name: String, kind: NewLibraryFile) = createInLibrary(name, kind)
    override suspend fun findFiles(id: String, query: String, mode: FileSearchMode, cursor: String?): FileSearchPage {
        val files = mapOf("src/theme.kt" to "val padding = 16", "notes.md" to "Ready for review")
        return FileSearchPage(files.mapNotNull { (path, text) ->
            when {
                mode != FileSearchMode.Name && text.contains(query, true) -> FolderHit(path, false, 1, text)
                mode != FileSearchMode.Content && path.contains(query, true) -> FolderHit(path, false)
                else -> null
            }
        })
    }
    override suspend fun catalog(query: String) = listOf(PluginListing("Notebook", "Project notes", PluginSourceChoice.Package("notes"))).filter { it.title.contains(query, true) }
    override suspend fun connectors() = listOf(PluginListing("Calendar", "Read events", null, "calendar"))
    /** The plugins whose version is kept. */
    val held = mutableSetOf<String>()
    override suspend fun plugin(id: String) = PluginInfo("1.0", "Project notes", "agents", id in held, emptyList(), emptyMap())
    override suspend fun indexes() = emptyList<PluginIndex>()
    override suspend fun addIndex(url: String): PluginResult {
        check("indexApproval" in controls.value.features && validIndexAddress(url))
        return PluginResult.Card
    }
    override suspend fun removeIndex(url: String) = PluginResult.Card
    override suspend fun install(source: PluginSourceChoice) = PluginResult.Card
    override suspend fun upgrades() = listOf(PluginUpgrade("notes", "2.0", "New version"))
    override suspend fun updatePlugin(id: String) = PluginResult.Card
    override suspend fun pinPlugin(id: String, pinned: Boolean): PluginResult { if (pinned) held.add(id) else held.remove(id); return PluginResult.Applied }
    override suspend fun pluginScope(id: String, scope: String?) = PluginResult.Applied
    override suspend fun pluginPlace(id: String, place: String) = PluginResult.Applied
    override suspend fun pluginComputers(id: String, target: String, computers: List<String>) = PluginResult.Applied
    override suspend fun optOut(id: String, computer: String, out: Boolean) = PluginResult.Applied
    override suspend fun signOut(id: String, index: Int) = PluginResult.Card
    override suspend fun connectorSignIn(id: String, plugin: String) {}

    override val terminalText = kotlinx.coroutines.flow.MutableStateFlow<Map<String, TerminalText>>(emptyMap())
    override suspend fun openTerminal(id: String, computer: String, cols: Int, rows: Int): String {
        val tab = java.util.UUID.randomUUID().toString()
        terminalText.value += tab to TerminalText("$computer > ")
        return tab
    }
    val watching = mutableSetOf<Pair<String, String>>()
    override suspend fun joinTerminal(id: String, tab: String) {
        watching.add(id to tab)
        if (tab !in terminalText.value) terminalText.value += tab to TerminalText("Done", true, 0)
    }
    override suspend fun pauseTerminal(id: String, tab: String) { watching.remove(id to tab) }
    override suspend fun runLine(id: String, line: TerminalLine) = "command"
    override suspend fun writeTerminal(id: String, tab: String, text: String, paste: Boolean) {
        terminalText.value += tab to TerminalText(terminalText.value[tab]?.data.orEmpty() + text)
    }
    override suspend fun resizeTerminal(id: String, tab: String, cols: Int, rows: Int) {}
    override suspend fun closeTerminal(id: String, tab: String) { watching.remove(id to tab); terminalText.value -= tab }
    override suspend fun previews(id: String, callId: String, after: Long) = emptyList<PreviewImage>()
    override suspend fun search(query: String) = HistoryHits(listOf(HistoryHit("c1", null, "Review the garden plan", false))
        .filter { it.text.contains(query, true) }, false, false, emptyList())
    override suspend fun archived(query: String, cursor: String?) = OlderPage(listOf(OlderRow("older", "Garden plan", "Notes")).filter { it.title.contains(query, true) }, null)
    override suspend fun archivedMessages(id: String, cursor: String?) = OlderPage(listOf(OlderRow("1", "You", "Review the garden plan.")), null)
    override suspend fun outside() = OutsideChoices(listOf(OlderRow("sample", "Review notes", "Garden")), emptyList())
    override suspend fun adopt(choice: String) = "c1"
    /** Codex last read two hours ago, its 5 hours over since; Claude Code just read; Antigravity never. */
    var plansRead = SampleData.now.let { now ->
        PlansRead(listOf(PlanAmount("codex", "pro", "weekly", 46.0, now + 3 * 86_400_000L, now - 2 * 3_600_000L),
                         PlanAmount("claude-code", "max", "five_hour", 23.0, now + 4 * 3_600_000L, now - 120_000)),
                  listOf(PlanAmount("codex", "pro", "five_hour", 80.0, now - 3_600_000L, now - 2 * 3_600_000L)), listOf("antigravity"))
    }
    override suspend fun plans(computer: String?, opened: Boolean) = plansRead
    override suspend fun usage(computer: String?, from: Long, to: Long, by: String, bot: String?, session: String?): List<TokenAmount> {
        // A longer period has more of it.
        val part = if (from == 0L) 6.0 else (to - from) / 604_800_000.0
        // Of all time some of it is a provider's own word; of a week all of it is reckoned.
        fun of(key: String, input: Int, output: Int, usd: Double?, reported: Double? = null) =
            TokenAmount(key, (input * part).toLong(), (output * part).toLong(), usd?.times(part), reported = reported?.takeIf { from == 0L }?.times(part))
        return when (by) {
            "source" -> listOf(of("claude-code", 758_000, 74_000, null).copy(inPlan = true), of("codex", 535_000, 41_000, null), of("moss", 2_040_000, 208_000, 5.41), of("opencode", 117_000, 7000, 0.04, 0.04))
            "model" -> listOf(of("anthropic/claude-opus", 2_275_000, 232_000, 5.45, 3.35).copy(speed = AnswerSpeed(62.3, 1430, 120)), of("moss-cloud/haiku", 640_000, 57_000, 0.0), of("unknown", 535_000, 41_000, null))
            "bot" -> listOf(of("-", 1_375_000, 129_000, 2.35, 2.35), of("alpha", 1_200_000, 120_000, 3.1, 1.0), of("luna", 90_000, 8000, 0.0))
            "computer" -> listOf(of("Laptop", 275_000, 28_000, 0.4), of("Studio", 2_300_000, 221_000, 5.05))
            "day" -> {
                // Each week alike: a day without use, one with nothing priced, one free.
                val week = listOf(0.22 to 1.2, 0.1 to null, null, 0.31 to 2.4, 0.05 to 0.0, 0.18 to 0.9, 0.14 to 0.95)
                fun day(at: Long) = java.time.Instant.ofEpochMilli(at).atZone(java.time.ZoneId.systemDefault()).toLocalDate()
                generateSequence(day(to)) { it.minusDays(1) }.takeWhile { it >= day(from) }.take(42).toList().mapIndexedNotNull { i, d ->
                    week[i % 7]?.let { (share, usd) -> TokenAmount(d.toString(), (3_450_000 * share).toLong(), (330_000 * share).toLong(), usd, reported = usd?.takeIf { from == 0L && i % 7 == 3 }) }
                }
            }
            "session" -> listOf(of("-", 40_000, 3000, null), of("c1", 1_200_000, 120_000, 3.1))
            "kind" -> when {
                bot == "alpha" -> listOf(of("-", 960_000, 100_000, 2.48), of("own", 240_000, 20_000, 0.5), of("service:Voice", 0, 0, 0.12))
                session == "c1" -> listOf(of("unpriced:Voice", 0, 0, null))
                else -> emptyList()
            }
            else -> emptyList()
        }
    }
    override suspend fun usageRows(computer: String?, from: Long, to: Long, cursor: String?) = UsagePage(usage(computer, from, to, "model"), null)

    val projectRows = mutableMapOf("c1" to ProjectInfo("c1", "Garden", "Studio", "home/Studio/Garden"))
    val memberships = mutableMapOf<String, String?>()
    override suspend fun projects() = projectRows.values.toList()
    override suspend fun project(id: String) = ProjectContent(projectRows.getValue(id), listOf(ProjectMember("c2", "Review", "ready", "Studio", false)),
        listOf("Review the plan" to "Review the plan and list open questions."), false)
    override suspend fun saveProject(before: ProjectInfo, after: ProjectInfo) { projectRows[before.id] = after }
    override suspend fun moveToProject(session: String, project: String?) { memberships[session] = project }
    override suspend fun openMember(project: String, session: String) { require(project in projectRows) }
    override suspend fun tellProject(id: String, text: String, message: String) = 2L to emptyList<String>()
    private val texts = mutableMapOf<Pair<String?, String?>, String>()
    override suspend fun notes() = listOf(ProjectNote("Garden", "Garden", "MOSS.md", texts.keys.filter { it.first == "Garden" }.mapNotNull { it.second }))
    override suspend fun note(project: String?, name: String?) = texts[project to name].orEmpty()
    override suspend fun saveNote(project: String?, name: String?, text: String?) {
        if (text == null) texts.remove(project to name) else texts[project to name] = text
    }
    private val schedules = mutableMapOf<String, CodingRoutine>()
    override suspend fun routines() = CodingRoutines(schedules.values.toList(), emptyList())
    override suspend fun routine(row: CodingRoutine) = CodingRuns(schedules.getValue(requireNotNull(row.id)), emptyList())
    override suspend fun saveRoutine(row: CodingRoutine) { val id = row.id ?: java.util.UUID.randomUUID().toString(); schedules[id] = row.copy(id = id) }
    override suspend fun pauseRoutine(row: CodingRoutine, paused: Boolean) = saveRoutine(row.copy(paused = paused))
    override suspend fun runRoutine(row: CodingRoutine): String { saveRoutine(row.copy(running = "c1")); return "c1" }
    override suspend fun openRun(computer: String, session: String) {}
    override suspend fun stopRoutine(row: CodingRoutine) = saveRoutine(row.copy(running = null))
    override suspend fun deleteRoutine(row: CodingRoutine) { schedules.remove(row.id) }

    /** What each page was asked to be shown as, in order. */
    val shownAs = mutableListOf<PageDevice?>()
    val pointedAt = mutableListOf<PageChoice>()
    /** The page is told its size: a test's own, over its watch. */
    var onShowAs: (PageDevice?) -> Unit = {}
    var pageAway = false
    /** The page went on since it was read. */
    var pageChanged = false
    /** The picture the person points in; a test without the platform's graphics gives its own. */
    var pagePicture: () -> ByteArray = { SampleData.tabJPEG(217, "Quarterly report") }
    override suspend fun pointAt(tab: String, on: String?): PageReading {
        if (pageAway) error("away")
        return PageReading("Quarterly report", "https://example.com/reports/q3", 640.0, 400.0, listOf(
            PagePart(PageArea(16.0, 24.0, 420.0, 72.0), "heading", "Quarterly report"), PagePart(PageArea(16.0, 120.0, 600.0, 200.0), "section", ""),
            PagePart(PageArea(40.0, 240.0, 160.0, 48.0), "button", "Download")), pagePicture())
    }
    override suspend fun pointed(tab: String, of: PageChoice, on: String?): PartWords { if (pageAway) error("away"); if (pageChanged) throw PageChanged(); pointedAt += of; return PartWords("Download\nas a table", "main > section") }
    override suspend fun showAs(tab: String, stream: String, device: PageDevice?, on: String?) { if (pageAway) error("away"); shownAs += device; onShowAs(device) }
    override val controls = kotlinx.coroutines.flow.MutableStateFlow(PhoneControls(setOf("private", "worktree", "terminals", "archive", "plugins", "outside", "toolPreview", "fileSearch", "libraryCreate", "indexApproval", "deleteSession", "deleteSideChats", "saveFile", "browserPoint", "browserDevice")))
    var privateStart: suspend (String, String?, String?) -> String = { _, _, _ -> error("No linked environment") }
    var privateClose: (String) -> Unit = {}
    override suspend fun startPrivate(computer: String, model: String?, effort: String?): String {
        val id = privateStart(computer, model, effort)
        controls.value = controls.value.copy(privateChats = controls.value.privateChats + id)
        return id
    }
    /** The link is down: nothing is known of what the environment offers. [back]: it is up again, with the private chats it still holds. */
    fun away() { before = controls.value; controls.value = PhoneControls() }
    fun back(kept: Boolean) { controls.value = before.copy(privateChats = if (kept) before.privateChats else emptySet()) }
    private var before = PhoneControls()
    override suspend fun closePrivate(id: String) {
        require(id in controls.value.privateChats)
        privateClose(id)
        controls.value = controls.value.copy(privateChats = controls.value.privateChats - id)
    }
    var order: String = ""
    override suspend fun panelOrder() = order
    override suspend fun setPanelOrder(order: String) { this.order = order }
    val seen = mutableSetOf<Pair<String, String>>()
    override suspend fun compare(id: String, base: String?, target: String?) = SessionChanges(listOf(
        FileChange("notes.md", "modified", 1, 1, listOf(PatchLine("header", "@@ -1 +1 @@"), PatchLine("del", "Draft", 1),
            PatchLine("add", "Ready for review", new = 1)), mark = "notes", seen = (id to "notes") in seen),
        FileChange("src/theme.kt", "added", 1, 0, listOf(PatchLine("add", "val padding = 16")))),
        base = base ?: "main", bases = listOf("main", "next"), target = target ?: "working tree", targets = listOf("working tree", "last commit"))
    override suspend fun markSeen(id: String, path: String, mark: String, seen: Boolean) {
        if (seen) this.seen.add(id to mark) else this.seen.remove(id to mark)
    }
    override suspend fun turnChanges(id: String, calls: List<String>) = compare(id, null, null)
    override suspend fun diffLines(id: String, path: String, base: String?, target: String?, from: Long, to: Long) = (from..to).map { "Line $it" }
    private val prs = mutableMapOf<String, PullRequest>()
    override suspend fun overview(id: String) = ChangeOverview("sample/notes", "main", "next", 2, 1, 1, id !in prs, listOfNotNull(prs[id]))
    override suspend fun createPr(id: String, title: String?, body: String?, base: String?, draft: Boolean) =
        PullRequest(42, title ?: "Review notes", "", if (draft) "draft" else "open", false).also { prs[id] = it }
    override suspend fun unlinkPr(id: String, url: String) { prs.remove(id) }
    val turns = mutableMapOf<String, TurnInfo>()
    override suspend fun turnInfo(id: String) = turns[id] ?: TurnInfo()
    override suspend fun dismissQuestion(id: String, seq: Long) { dismissed[id] = seq }
    val dismissed = mutableMapOf<String, Long>()

    val styles = mutableMapOf<String, String>()
    val many = mutableMapOf<String, Boolean>()
    val thresholds = mutableMapOf<String, Long?>()
    private val current = mutableMapOf<String, String>()
    val roots = mutableMapOf<String, String>()
    override suspend fun context(id: String) = ContextReport(11500, 64000, true, listOf(
        ContextCount("Messages", 9500, emptyList()), ContextCount("Skills", 2000, listOf("Design" to 2000L))))
    override suspend fun setStyle(id: String, style: String) { styles[id] = style }
    override suspend fun setMany(id: String, on: Boolean) { many[id] = on }
    override suspend fun setCompactAt(id: String, size: Long?) { thresholds[id] = size }
    override suspend fun suggestions(id: String) = listOf("Run the tests", "Show the changes")
    override suspend fun branches(id: String) = BranchList(current[id] ?: "main", listOf("main", "next", current[id]).filterNotNull().distinct().map { CodeBranch(it, it) })
    override suspend fun switchBranch(id: String, branch: String, create: Boolean): String { current[id] = branch; return branch }
    override suspend fun changeFolder(id: String, folder: String) { roots[id] = folder }
    override suspend fun points(id: String) = listOf(FilePoint("first", "Add a toolbar", SampleData.now))
    override suspend fun pointLook(id: String, point: String) = RewindPreview("revision", 1, 0, listOf("Toolbar.kt" to "Change"), 0, emptyList())
    override suspend fun goBack(id: String, point: String, now: String): Long { require(now == "revision"); return 1 }
    override suspend fun servers(id: String) = DevServers(emptyList(), null)
    override suspend fun openPage(id: String, url: String, tab: String?) = tab ?: "preview"

    private val clones = mutableMapOf<Pair<String, String>, CloneStatus>()
    override suspend fun folders(computer: String, root: String?): FolderList {
        val home = "home/$computer"
        val path = root ?: home
        val top = path == home
        return FolderList(CodeFolder(path, path.substringAfterLast('/'), if (top) null else "main"),
            if (top) null else path.substringBeforeLast('/'),
            if (top) listOf(CodeFolder("$home/Garden", "Garden", "main"), CodeFolder("$home/Maps", "Maps")) else emptyList(),
            false, if (top) null else path.substringAfterLast('/'), if (top) emptyList() else listOf(CodeBranch("main", "main"), CodeBranch("next", "next")))
    }
    override suspend fun repositories(computer: String, refresh: Boolean) = Repositories(true, listOf(
        Repository("sample/garden", "home/$computer/Garden", true), Repository("sample/notes", null, false)), false)
    override suspend fun cloneRepo(computer: String, repo: String): String {
        clones[computer to repo] = CloneStatus.Running("downloading", 45)
        return repo
    }
    override suspend fun cloneStatus(computer: String, clone: String): CloneStatus {
        val status = clones.getValue(computer to clone)
        if (status is CloneStatus.Running) clones[computer to clone] = CloneStatus.Done(CodeFolder("home/$computer/MOSS/$clone", clone.substringAfterLast('/')))
        return status
    }
    override suspend fun stopClone(computer: String, clone: String) { clones[computer to clone] = CloneStatus.Stopped }
}
