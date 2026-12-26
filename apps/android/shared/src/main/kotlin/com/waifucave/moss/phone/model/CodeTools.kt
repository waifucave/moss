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
    Export("Export session"), Turns("Answers"), Transcript("Transcript"), Label("Session label"), Icon("Session icon"),
    Tools("Session tools"), Context("Context"), Style("Output style"), Branch("Folder and branch"),
    Rewind("Restore files"), Browser("Browser"), Help("Commands"), Copy("Copy last answer"),
    Tasks("Background tasks"), Overview("Overview"), Move("Move"), Folders("Folders"), New("New session"),
    Plugins("Plugins"), Connectors("Connectors"), Files("Files"), Options("Options")
}

data class TurnInfo(val mode: String = "standard", val tokens: Long? = null, val running: Long? = null, val finished: Long? = null,
    val agentTokens: Long? = null, val label: String? = null, val unread: Boolean = false)

data class PullRequest(val number: Long, val title: String, val url: String, val status: String, val linked: Boolean)
data class ChangeOverview(val repo: String?, val base: String?, val branch: String, val added: Long, val removed: Long,
    val uncommitted: Long, val canCreate: Boolean, val prs: List<PullRequest>)

data class PhoneControls(val features: Set<String> = emptySet(), val privateChats: Set<String> = emptySet())

interface CodeTools {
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
