package com.waifucave.moss.phone.client

import com.waifucave.moss.phone.model.*

class FakeCodeTools : CodeTools {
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
