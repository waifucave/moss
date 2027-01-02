// The plugins' API is a door to the same things as the apps' and the phones' calls, so each of its members names the call it stands for
// (packages/protocol/src/lives.ts says where that call's thing lives), or `here`: the plugin's own on this device. MOSS Code's window reads its sessions
// through this door. A member without a line doesn't compile.
import type { ApiCallPath } from "./api-calls";

const HERE = "here";
export const API_LIVES = {
  confirm: HERE, confirmCard: HERE, t: HERE, recordCost: HERE, bell: HERE,
  "points.entries": HERE, "points.watch": HERE, "points.call": HERE, "points.active": HERE, "points.onActive": HERE, "points.send": HERE, "points.onMessage": HERE, "points.stream": HERE,
  "commands.run": "command.run", "commands.list": "command.list", "host.call": HERE, "host.on": HERE,
  "outside.run": HERE, "outside.serve": HERE, "outside.stop": HERE, "outside.spawn": HERE, "ui.send": HERE,
  "storage.synced.get": HERE, "storage.synced.keys": HERE, "storage.synced.set": HERE, "storage.synced.delete": HERE, "storage.synced.watch": HERE,
  "net.fetch": HERE, "net.page": HERE, "net.socket": HERE, "secrets.get": HERE, "keys.publicKey": HERE, "keys.open": HERE, "keys.delete": HERE,
  "settings.get": "plugin.settings.get", "settings.watch": "plugin.settings.get", "settings.set": "plugin.settings.set",
  "conversation.list": "session.list", "conversation.get": "session.get", "conversation.history": "session.history", "conversation.watch": "session.list",
  "conversation.follow": "session.attach", "conversation.note": "session.post", "conversation.send": "session.post", "conversation.answer": "session.answer",
  "memory.list": "memory.list", "memory.read": "memory.read", "bots.list": "bot.list", "bots.get": "bot.get", "bots.watch": "bot.list",
  "routines.list": "routine.list", "routines.runs": "routine.runs", "routines.fire": HERE, "routines.say": HERE,
  "computers.list": "computer.list", "computers.get": "computer.get", "computers.watch": "computer.list", "computers.holds": "hold.list",
  "computers.takeHold": HERE, "computers.releaseHold": HERE, "computers.setUserWorking": HERE, "computers.setActionRunning": HERE, "computers.mossWindows": HERE,
  "devices.list": "device.list", "devices.watch": "device.list", "devices.revoked": "device.list",
  "approvals.pending": "card.pending", "approvals.watch": "card.pending",
  "files.stat": "tree.stat", "files.readText": "tree.read", "files.readBytes": "tree.read", "files.write": "tree.write", "files.writeBegin": "tree.write", "files.writePiece": "tree.write",
  "files.writeEnd": "tree.write", "files.list": "tree.list", "files.remove": "tree.remove", "files.move": "tree.move", "files.glob": "tree.glob", "files.grep": "tree.grep", "files.watch": "tree.watch",
  "files.path": HERE, "files.folderSave": HERE, "files.pickOpen": HERE, "files.pickFolder": HERE, "files.pickSave": HERE, "files.url": HERE, "files.onDrop": HERE,
  "browser.toolCaller": HERE, "browser.tabs": "browser.tabs", "browser.open": "browser.open", "browser.close": "browser.close", "browser.navigate": "browser.navigate",
  "browser.show": "browser.show", "browser.hide": "browser.hide", "browser.screenshot": "browser.screenshot", "browser.cdp": "browser.cdp", "browser.point": "browser.point", "browser.watch": "browser.tabs",
  "browser.onCdpEvent": "browser.cdp", "browser.giveBack": "browser.giveBack",
  "terminal.open": "terminal.open", "terminal.join": "terminal.join", "terminal.input": "terminal.write", "terminal.onData": "terminal.open", "terminal.resize": "terminal.resize", "terminal.close": "terminal.close",
  "shell.state": HERE, "shell.watch": HERE, "shell.apps": HERE, "shell.account": HERE, "shell.openBotEditor": HERE, "shell.openPanel": HERE, "shell.closePanel": HERE, "shell.togglePanel": HERE,
  "shell.setSidebar": HERE, "shell.toggleSidebar": HERE, "shell.go": HERE, "shell.openSettings": HERE, "shell.dragWindow": HERE, "shell.provide": HERE,
  "plugins.install": "plugin.install", "usage.rows": "usage.rows", "usage.plans": "usage.plans", "usage.summary": "usage.summary", "usage.watch": "usage.rows",
  "logs.read": "plugin.logs", "logs.follow": "plugin.logs", "notify.send": "notify.send", "desktop.show": HERE, "desktop.close": HERE,
  "turns.take": HERE, "turns.done": HERE, "turns.extend": HERE, "turns.state": HERE, "turns.watch": HERE,
  "streams.open": HERE, "streams.accept": HERE, "streams.fromEngine": HERE, "streams.intoEngine": HERE, "streams.write": HERE, "streams.end": HERE, "streams.cancel": HERE, "streams.ack": HERE,
  "sessions.list": "session.list", "sessions.get": "session.get", "sessions.watch": "session.list", "sessions.history": "session.history", "sessions.follow": "session.attach", "sessions.names": HERE, "sessions.watchNames": HERE,
  "talks.say": "user.send", "talks.close": "talk.end", "talks.watch": "talk.list",
  "activity.list": "activity.list", "activity.watch": "activity.list", "pictures.list": "picture.list", "pictures.watch": "picture.list", "pictures.open": "picture.open", "pictures.publish": HERE,
  "downloads.status": HERE, "downloads.fetch": HERE, "downloads.list": HERE, "downloads.read": HERE, "downloads.program": HERE, "downloads.import": HERE,
  "tools.currentCaller": HERE, "tools.read": HERE, "elsewhere.tell": HERE, "elsewhere.watch": HERE, "model.complete": HERE, "model.background": HERE,
} as const satisfies Record<ApiCallPath, string>;
