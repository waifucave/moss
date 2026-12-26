package com.waifucave.moss.phone.client

import com.waifucave.moss.phone.model.*

class FakeCodeTools : CodeTools {
    override val controls = kotlinx.coroutines.flow.MutableStateFlow(PhoneControls(setOf("private", "worktree", "terminals", "archive", "plugins", "outside", "toolPreview")))
    var privateStart: suspend (String, String?, String?) -> String = { _, _, _ -> error("No linked environment") }
    var privateClose: (String) -> Unit = {}
    override suspend fun startPrivate(computer: String, model: String?, effort: String?): String {
        val id = privateStart(computer, model, effort)
        controls.value = controls.value.copy(privateChats = controls.value.privateChats + id)
        return id
    }
    override suspend fun closePrivate(id: String) {
        require(id in controls.value.privateChats)
        privateClose(id)
        controls.value = controls.value.copy(privateChats = controls.value.privateChats - id)
    }
    var order: String = ""
    override suspend fun panelOrder() = order
    override suspend fun setPanelOrder(order: String) { this.order = order }
    var readLibrary: suspend (String, String?) -> LibraryPage = { _, _ -> LibraryPage(emptyList()) }
    override suspend fun projectLibrary(session: String?, query: String, sort: String, computer: String?, cursor: String?): LibraryPage {
        val page = readLibrary(query, cursor)
        val rows = page.items.filter { (session == null || it.source == session) && (computer == null || it.on == computer) }
        return page.copy(items = when (sort) { "oldest" -> rows.sortedBy { it.at }; "name" -> rows.sortedBy { it.name }; else -> rows })
    }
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
