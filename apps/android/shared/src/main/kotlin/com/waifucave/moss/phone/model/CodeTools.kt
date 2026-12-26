package com.waifucave.moss.phone.model

/** Identity and display text stay separate. Send the original tree path and branch name back. */
data class Worktree(val base: String? = null)
data class CodeBranch(val id: String, val title: String, val elsewhere: Boolean = false, val remote: Boolean = false)
data class CodeFolder(val root: String, val title: String, val branch: String? = null)
data class FolderList(val here: CodeFolder, val parent: String?, val children: List<CodeFolder>, val more: Boolean,
    val repository: String?, val branches: List<CodeBranch>)
data class Repository(val repo: String, val root: String?, val privateRepo: Boolean)
data class Repositories(val signedIn: Boolean, val items: List<Repository>, val more: Boolean)
sealed interface CloneStatus {
    data class Running(val step: String, val percent: Int?) : CloneStatus
    data class Done(val folder: CodeFolder) : CloneStatus
    data class Failed(val why: String) : CloneStatus
    data object Stopped : CloneStatus
}

data class StyleOption(val id: String, val name: String, val about: String)
data class AgentGroup(val on: Boolean, val atOnce: Int, val helpers: Boolean)
data class CompactSize(val limit: Long, val room: Long)
data class ContextCount(val name: String, val tokens: Long, val items: List<Pair<String, Long>>)
data class ContextReport(val tokens: Long?, val window: Long?, val measured: Boolean, val parts: List<ContextCount>,
    val place: CompactSize? = null, val compacting: String? = null)
data class BranchList(val current: String?, val branches: List<CodeBranch>)
data class FilePoint(val id: String, val text: String, val at: Long)
data class RewindPreview(val now: String, val total: Long, val after: Long, val files: List<Pair<String, String>>,
    val largeTotal: Long, val large: List<String>)
data class DevServer(val title: String, val url: String, val inside: Boolean)
data class DevServers(val servers: List<DevServer>, val notice: String?)

enum class CodePage(val title: String) {
    Terminal("Terminal"), Usage("Usage"), Older("Older conversations"), Import("Import conversation"),
    Projects("Projects"), MoveProject("Move to project"), Routines("Coding routines"), Memory("Instructions and memory"),
    Export("Export session"), Turns("Answers"), Transcript("Transcript"), Label("Session label"), Icon("Session icon"),
    Tools("Session tools"), Context("Context"), Style("Output style"), Branch("Folder and branch"),
    Rewind("Restore files"), Browser("Browser"), Help("Commands"), Copy("Copy last answer"),
    Tasks("Background tasks"), Overview("Overview"), Move("Move"), Folders("Folders"), New("New session"),
    Plugins("Plugins"), Connectors("Connectors"), Files("Files"), Options("Options")
}

data class TurnInfo(val mode: String = "standard", val tokens: Long? = null, val running: Long? = null, val finished: Long? = null,
    val agentTokens: Long? = null, val label: String? = null, val unread: Boolean = false,
    val tabs: List<TerminalTab> = emptyList(), val request: PanelRequest? = null)

data class PullRequest(val number: Long, val title: String, val url: String, val status: String, val linked: Boolean)
data class ChangeOverview(val repo: String?, val base: String?, val branch: String, val added: Long, val removed: Long,
    val uncommitted: Long, val canCreate: Boolean, val prs: List<PullRequest>)

data class PhoneControls(val features: Set<String> = emptySet(), val privateChats: Set<String> = emptySet())

data class ProjectInfo(val id: String, val name: String, val computer: String, val root: String, val pinned: Boolean = false,
    val finished: Boolean = false, val offline: Boolean = false, val goal: String = "", val instructions: String = "",
    val folders: List<String> = emptyList(), val icon: String? = null, val colour: String? = null, val last: Long = 0)
data class ProjectMember(val id: String, val title: String, val status: String, val computer: String, val attention: Boolean)
data class ProjectContent(val project: ProjectInfo, val members: List<ProjectMember>, val suggestions: List<Pair<String, String>>, val looking: Boolean)
data class ProjectNote(val project: String, val name: String, val file: String?, val notes: List<String>)
data class CodingRoutine(val id: String?, val computer: String, val name: String, val schedule: String, val root: String,
    val backend: String, val model: String? = null, val effort: String? = null, val instructions: String = "",
    val paused: Boolean = false, val running: String? = null, val offline: Boolean = false, val next: Long? = null, val needsYou: Boolean = false)
data class CodingRoutines(val rows: List<CodingRoutine>, val away: List<String>)
data class CodingRun(val id: String, val at: Long, val outcome: String, val summary: String?)
data class CodingRuns(val routine: CodingRoutine, val runs: List<CodingRun>)

data class HistoryHit(val session: String, val seq: Long?, val text: String, val mine: Boolean)
data class HistoryHits(val hits: List<HistoryHit>, val reading: Boolean, val cut: Boolean, val away: List<String>)
data class OlderRow(val id: String, val title: String, val detail: String)
data class OlderPage(val items: List<OlderRow>, val cursor: String?)
data class OutsideChoices(val rows: List<OlderRow>, val failed: List<String>)
data class PlanAmount(val title: String, val percent: Double, val reset: Long?, val note: String?)
data class TokenAmount(val title: String, val input: Long, val output: Long, val usd: Double?, val at: Long? = null)
data class UsagePage(val rows: List<TokenAmount>, val next: String?)

data class TerminalTab(val id: String, val title: String, val running: Boolean, val away: Boolean)
data class TerminalText(val data: String = "", val ended: Boolean = false, val exitCode: Long? = null, val pipes: Boolean = false)
data class TerminalLine(val seq: Long, val at: Int, val text: String)
data class PanelRequest(val at: Long, val what: String, val tab: String?, val path: String?, val url: String?)
data class PreviewImage(val name: String, val bytes: ByteArray)

interface CodeTools {
    val terminalText: kotlinx.coroutines.flow.StateFlow<Map<String, TerminalText>>
    suspend fun openTerminal(id: String, computer: String, cols: Int, rows: Int): String
    suspend fun joinTerminal(id: String, tab: String)
    suspend fun runLine(id: String, line: TerminalLine): String
    suspend fun writeTerminal(id: String, tab: String, text: String, paste: Boolean)
    suspend fun resizeTerminal(id: String, tab: String, cols: Int, rows: Int)
    suspend fun closeTerminal(id: String, tab: String)
    suspend fun previews(id: String, callId: String, after: Long): List<PreviewImage>
    suspend fun search(query: String): HistoryHits
    suspend fun archived(query: String, cursor: String?): OlderPage
    suspend fun archivedMessages(id: String, cursor: String?): OlderPage
    suspend fun outside(): OutsideChoices
    suspend fun adopt(choice: String): String
    suspend fun plans(computer: String?): List<PlanAmount>
    suspend fun usage(computer: String?, from: Long, to: Long, by: String): List<TokenAmount>
    suspend fun usageRows(computer: String?, from: Long, to: Long, cursor: String?): UsagePage
    suspend fun projects(): List<ProjectInfo>
    suspend fun project(id: String): ProjectContent
    suspend fun saveProject(before: ProjectInfo, after: ProjectInfo)
    suspend fun moveToProject(session: String, project: String?)
    suspend fun openMember(project: String, session: String)
    suspend fun tellProject(id: String, text: String, message: String): Pair<Long, List<String>>
    suspend fun notes(): List<ProjectNote>
    suspend fun note(project: String?, name: String?): String
    suspend fun saveNote(project: String?, name: String?, text: String?)
    suspend fun routines(): CodingRoutines
    suspend fun routine(row: CodingRoutine): CodingRuns
    suspend fun saveRoutine(row: CodingRoutine)
    suspend fun pauseRoutine(row: CodingRoutine, paused: Boolean)
    suspend fun runRoutine(row: CodingRoutine): String
    suspend fun openRun(computer: String, session: String)
    suspend fun stopRoutine(row: CodingRoutine)
    suspend fun deleteRoutine(row: CodingRoutine)
    val controls: kotlinx.coroutines.flow.StateFlow<PhoneControls>
    suspend fun startPrivate(computer: String, model: String?, effort: String?): String
    suspend fun closePrivate(id: String)
    suspend fun panelOrder(): String?
    suspend fun setPanelOrder(order: String)
    suspend fun projectLibrary(session: String?, query: String, sort: String, computer: String?, cursor: String?): LibraryPage
    suspend fun compare(id: String, base: String?, target: String?): SessionChanges
    suspend fun diffLines(id: String, path: String, base: String?, target: String?, from: Long, to: Long): List<String>
    suspend fun markSeen(id: String, path: String, mark: String, seen: Boolean)
    suspend fun turnChanges(id: String, calls: List<String>): SessionChanges
    suspend fun overview(id: String): ChangeOverview
    suspend fun createPr(id: String, title: String?, body: String?, base: String?, draft: Boolean): PullRequest
    suspend fun unlinkPr(id: String, url: String)
    suspend fun turnInfo(id: String): TurnInfo
    suspend fun dismissQuestion(id: String, seq: Long)
    suspend fun context(id: String): ContextReport
    suspend fun setStyle(id: String, style: String)
    suspend fun setMany(id: String, on: Boolean)
    suspend fun setCompactAt(id: String, size: Long?)
    suspend fun suggestions(id: String): List<String>
    suspend fun branches(id: String): BranchList
    suspend fun switchBranch(id: String, branch: String, create: Boolean): String
    suspend fun changeFolder(id: String, folder: String)
    suspend fun points(id: String): List<FilePoint>
    suspend fun pointLook(id: String, point: String): RewindPreview
    suspend fun goBack(id: String, point: String, now: String): Long
    suspend fun servers(id: String): DevServers
    suspend fun openPage(id: String, url: String, tab: String?): String
    suspend fun folders(computer: String, root: String?): FolderList
    suspend fun repositories(computer: String, refresh: Boolean): Repositories
    suspend fun cloneRepo(computer: String, repo: String): String
    suspend fun cloneStatus(computer: String, clone: String): CloneStatus
    suspend fun stopClone(computer: String, clone: String)
}
