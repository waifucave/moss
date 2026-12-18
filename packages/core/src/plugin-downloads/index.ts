// A plugin's pinned downloads (the manifest's `downloads`): the engine's store, the plugin API's calls, and where they
// are kept and served.
export { downloadsApi, hostProgramsPicksViaFiles, hostRunsPrograms, programDownloadFolders } from "./api";
export { declaredDownloadNames, PluginDownloads, type DownloadStamp, type DownloadState, type DownloadStatusView, type PluginDownloadsOptions } from "./store";
export { DOWNLOAD_FILES, DOWNLOAD_STAMP, downloadBase, downloadFilesFolder, downloadFolder, downloadsRoot, pluginDownloadsFolder } from "./paths";
export { DOWNLOAD_CHECKED, DOWNLOAD_PROGRAM_PREFIX, checkDownloadProgram, parseDownloadProgram, type DownloadProgram } from "./program";
export { UNPACK_MAX_BYTES, UNPACK_MAX_FILES } from "./unpack";
