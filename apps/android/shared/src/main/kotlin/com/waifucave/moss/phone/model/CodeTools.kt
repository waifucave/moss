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

interface CodeTools {
    suspend fun folders(computer: String, root: String?): FolderList
    suspend fun repositories(computer: String, refresh: Boolean): Repositories
    suspend fun cloneRepo(computer: String, repo: String): String
    suspend fun cloneStatus(computer: String, clone: String): CloneStatus
    suspend fun stopClone(computer: String, clone: String)
}
