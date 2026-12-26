package com.waifucave.moss.phone.ui

import androidx.compose.foundation.layout.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.unit.dp
import com.waifucave.moss.phone.model.*
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.launch
import com.waifucave.moss.phone.vm.NewSessionModel
import kotlinx.coroutines.delay

@Composable
internal fun StartFolders(model: NewSessionModel, done: () -> Unit) {
    val computer = model.environment ?: model.hostName
    key(computer) {
        FolderBrowser(model.code, computer, model.folder.takeIf { it.startsWith("home/$computer/") },
            model.cloning, { model.cloning = it }, done, worktrees = !model.creatingProject && "worktree" in model.code.controls.collectAsState().value.features) { path, tree ->
            model.chooseFolder(path, tree)
            done()
        }
    }
}

@Composable
internal fun FolderBrowser(code: CodeTools, computer: String, initial: String?, clone: String?, track: (String?) -> Unit,
                          close: () -> Unit, worktrees: Boolean = true, choose: (String, Worktree?) -> Unit) {
    var root by remember { mutableStateOf(initial) }
    var github by remember { mutableStateOf(clone != null) }
    var refresh by remember { mutableIntStateOf(0) }
    var query by remember(root, github) { mutableStateOf("") }
    val action = rememberSheetOperation()
    fun browse(path: String?) { root = path; github = false; action.notice = null }
    fun up() {
        when {
            clone != null -> close()
            github -> github = false
            root != null -> browse(null)
            else -> close()
        }
    }
    BottomSheet(if (github) "GitHub" else computer, "browse-folders", ::up) {
        action.Status()
        if (clone != null) {
            var progress by remember(clone) { mutableStateOf("Connecting") }
            var failed by remember(clone) { mutableStateOf(false) }
            LaunchedEffect(clone, refresh) {
                failed = false
                try {
                    while (true) {
                        when (val state = code.cloneStatus(computer, clone)) {
                            is CloneStatus.Done -> { track(null); browse(state.folder.root); break }
                            is CloneStatus.Failed -> { track(null); action.notice = state.why; break }
                            CloneStatus.Stopped -> { track(null); action.notice = "Clone stopped."; break }
                            is CloneStatus.Running -> progress = state.step.replaceFirstChar { it.uppercase() } + (state.percent?.let { " $it%" } ?: "")
                        }
                        delay(1000)
                    }
                } catch (e: CancellationException) { throw e } catch (_: Exception) { failed = true }
            }
            if (failed) SheetRow("Check clone again", "Couldn’t read progress.", false, "clone-check") { refresh++ }
            else CodeNote(progress)
            SheetRow("Stop clone", null, false, "clone-stop", enabled = !action.busy) {
                action.run("Couldn’t stop the clone.") { code.stopClone(computer, clone); refresh++ }
            }
            return@BottomSheet
        }
        if (github) {
            fun start(name: String) = action.run("Couldn’t start the clone. Check the name and GitHub access on $computer.") {
                track(code.cloneRepo(computer, name))
            }
            CodeField("Find or enter owner/repository", query, "repo-name") { query = it }
            val repo = query.trim()
            if ('/' in repo) SheetRow("Clone $repo", computer, false, "repo-clone", enabled = !action.busy) { start(repo) }
            TextButton({ refresh++ }) { Text("Refresh repositories") }
            CodeRead(refresh, { code.repositories(computer, refresh > 0) }) { list ->
                if (!list.signedIn) CodeNote("Sign in to GitHub on $computer to list repositories. You can still enter a public repository.")
                if (list.more) CodeNote("Showing the most recent repositories.")
                SheetGroup {
                    list.items.filter { it.repo.contains(repo, true) }.forEach { item ->
                        SheetRow(item.repo, if (item.root != null) "Browse" else if (item.privateRepo) "Clone private repository" else "Clone",
                            false, "repo-row", enabled = !action.busy) { item.root?.let { browse(it) } ?: start(item.repo) }
                    }
                }
            }
            return@BottomSheet
        }
        Row {
            if (root != null) TextButton({ browse(null) }) { Text("Home") }
            TextButton({ github = true }) { Text("GitHub") }
        }
        key(root) {
            CodeRead(root, { code.folders(computer, root) }) { list ->
                val path = list.here.root
                list.parent?.let { parent ->
                    SheetRow("Up a folder", parent.substringAfterLast('/'), false, "folder-up") { browse(parent) }
                    SheetGroup {
                        SheetRow("Use " + list.here.title, list.here.branch, false, "folder-use", MossIcon.Folder.vector) { choose(path, null) }
                        if (worktrees && list.repository != null) {
                            var bases by remember { mutableStateOf(false) }
                            SheetRow("New worktree", list.repository, bases, "folder-worktree", MossIcon.Worktree.vector) { bases = !bases }
                            if (bases) {
                                SheetRow("From current commit", list.here.branch, false, "tree-current") { choose(path, Worktree()) }
                                var filter by remember { mutableStateOf("") }
                                CodeField("Find base branch", filter, "base-search") { filter = it }
                                list.branches.filter { it.title.contains(filter, true) }.forEach { b ->
                                    SheetRow(b.title, if (b.remote) "Remote" else null, false, "tree-base") { choose(path, Worktree(b.id)) }
                                }
                            }
                        }
                    }
                }
                if (list.children.size > 6) CodeField("Find folder", query, "folder-search") { query = it }
                SheetSection("Folders") {
                    list.children.filter { it.title.contains(query, true) }.forEach { child ->
                        SheetRow(child.title, child.branch, false, "browse-child", MossIcon.Folder.vector) { browse(child.root) }
                    }
                    if (list.children.isEmpty()) CodeNote("No folders inside.")
                    if (list.more) CodeNote("Only the first folders are shown. You can also enter a path.")
                }
            }
        }
    }
}
