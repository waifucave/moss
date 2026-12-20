// Runs in the bundled workbench's workspace extension host. Report just the
// front file's basename, never a path or buffer contents, to its panel.
const vscode = require("vscode");
const { createHash } = require("node:crypto");
const { join, basename } = require("node:path");
const { writeFileSync } = require("node:fs");

exports.activate = context => {
  const dir = process.env.MOSS_EDITOR_TITLES;
  if (!dir) return;
  const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? "";
  const key = createHash("sha256").update(root).digest("hex");
  const report = () => {
    const input = vscode.window.tabGroups.activeTabGroup.activeTab?.input;
    const uri = input?.uri;
    const name = uri && ["file", "vscode-remote", "untitled"].includes(uri.scheme) ? basename(uri.fsPath) : "";
    try { writeFileSync(join(dir, key), name); } catch { /* The folder name remains the fallback. */ }
  };
  report();
  context.subscriptions.push(vscode.window.tabGroups.onDidChangeTabs(report),
    vscode.window.tabGroups.onDidChangeTabGroups(report), vscode.window.onDidChangeActiveTextEditor(report));
  const timer = setInterval(report, 5000);
  context.subscriptions.push({ dispose: () => clearInterval(timer) });
};
