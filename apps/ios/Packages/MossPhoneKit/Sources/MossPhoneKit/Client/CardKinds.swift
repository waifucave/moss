#if DEBUG
import Foundation

/// One card of each kind a bot can bring up: the engine's own cards (`packages/core/test/approvals/engine-cards.json`) with the words the
/// owner asked for, a short title and one sentence that says what happens and names the thing. The `cardKinds` scenario shows them one after the other, `-kind N` one alone.
extension SampleData {
    static let cardKinds: [Card] = {
        let all = (try? JSONSerialization.jsonObject(with: Data(kindsJSON.utf8))) as? [[String: Any]] ?? []
        return all.compactMap { one in (try? JSONSerialization.data(withJSONObject: one)).flatMap { Card.read(json: String(decoding: $0, as: UTF8.self)) } }
            + [accessCards[2], pluginOKCard]
    }()
    private static let kindsJSON = #"""
        [
        {
        "id": "card_kind0000",
        "kind": "tool",
        "computer": "Studio",
        "session": "s_alpha",
        "bot": "alpha",
        "ownedBy": [
        "alpha"
        ],
        "origin": "user",
        "issuedAt": 1,
        "expiresAt": null,
        "fields": {
        "title": {
        "type": "text",
        "text": "Run a command?"
        },
        "what": {
        "type": "text",
        "text": "Alpha wants to delete the old build folder."
        },
        "command": {
        "type": "code",
        "code": "rm -rf build",
        "language": "sh"
        },
        "computer": {
        "type": "code",
        "code": "Studio"
        },
        "reason": {
        "type": "text",
        "text": "The bot didn't wait for this: if you allow it, it runs once, by itself, in the background, and the bot gets what it printed."
        },
        "detail": {
        "type": "rows",
        "rows": [
        {
        "label": "Working folder",
        "value": "/Users/ada/Projects/site/scratch/alpha"
        }
        ]
        },
        "rule": {
        "type": "rows",
        "rows": [
        {
        "label": "kind",
        "value": "command"
        },
        {
        "label": "target",
        "value": "rm -rf build"
        },
        {
        "label": "bot",
        "value": "alpha"
        },
        {
        "label": "computers",
        "value": "Studio"
        }
        ]
        }
        },
        "options": [
        {
        "id": "approve",
        "kind": "approve",
        "label": "Allow"
        },
        {
        "id": "always",
        "kind": "approve",
        "label": "Always allow",
        "remember": "always"
        },
        {
        "id": "deny",
        "kind": "deny",
        "label": "Deny"
        }
        ],
        "say": {
        "ask": "Run a command?",
        "labels": {
        "title": "Request",
        "what": "Tool",
        "command": "Command",
        "computer": "Environment",
        "reason": "Why",
        "detail": "Details",
        "rule": "What Always keeps"
        },
        "always": "Always: Alpha may run exactly this command on Studio, in any folder",
        "said": [
        "computer",
        "rule",
        "title"
        ]
        },
        "hash": "0000000000000000000000000000000000000000000000000000000000000001"
        },
        {
        "id": "card_kind0001",
        "kind": "tool",
        "computer": "Studio",
        "session": "s_alpha",
        "bot": "alpha",
        "ownedBy": [
        "alpha"
        ],
        "origin": "user",
        "issuedAt": 2,
        "expiresAt": null,
        "fields": {
        "title": {
        "type": "text",
        "text": "Run a command outside the sandbox?"
        },
        "what": {
        "type": "text",
        "text": "Alpha wants to update what Homebrew installed on Studio."
        },
        "command": {
        "type": "code",
        "code": "brew upgrade",
        "language": "sh"
        },
        "computer": {
        "type": "code",
        "code": "Studio"
        },
        "reason": {
        "type": "text",
        "text": "It runs as you, with the network and everything your account can reach. The bot didn't wait for this: if you allow it, it gets a message and may run exactly this command once."
        }
        },
        "options": [
        {
        "id": "approve",
        "kind": "approve",
        "label": "Allow"
        },
        {
        "id": "deny",
        "kind": "deny",
        "label": "Deny"
        }
        ],
        "say": {
        "ask": "Run a command outside the sandbox?",
        "labels": {
        "title": "Request",
        "what": "Tool",
        "command": "Command",
        "computer": "Environment",
        "reason": "Why"
        },
        "said": [
        "title"
        ]
        },
        "hash": "0000000000000000000000000000000000000000000000000000000000000002"
        },
        {
        "id": "card_kind0002",
        "kind": "tool",
        "computer": "Studio",
        "session": "s_alpha",
        "bot": "alpha",
        "ownedBy": [
        "luna"
        ],
        "origin": "user",
        "issuedAt": 3,
        "expiresAt": null,
        "fields": {
        "title": {
        "type": "text",
        "text": "Change a file?"
        },
        "what": {
        "type": "text",
        "text": "Alpha wants to write your packing list."
        },
        "paths": {
        "type": "code",
        "code": "/Users/ada/Documents/packing.txt"
        },
        "computer": {
        "type": "code",
        "code": "Studio"
        },
        "reason": {
        "type": "text",
        "text": "This file is outside the folders its commands may write to at \"Accept edits\" on Studio. Its file tools may change files in /tmp/run/accept-edits-elsewhere-3dXbCs/x until this conversation ends or MOSS restarts (its commands still can't write there), or you can allow only this change."
        }
        },
        "options": [
        {
        "id": "once",
        "kind": "approve",
        "label": "Just this file"
        },
        {
        "id": "folder",
        "kind": "approve",
        "label": "Any file in Documents"
        },
        {
        "id": "deny",
        "kind": "deny",
        "label": "Deny"
        }
        ],
        "say": {
        "ask": "Change a file?",
        "labels": {
        "title": "Request",
        "what": "Tool",
        "paths": "Files",
        "computer": "Environment",
        "reason": "Why"
        },
        "said": [
        "computer",
        "title"
        ]
        },
        "hash": "0000000000000000000000000000000000000000000000000000000000000003"
        },
        {
        "id": "card_kind0003",
        "kind": "tool",
        "computer": "Studio",
        "session": "s_alpha",
        "bot": "alpha",
        "ownedBy": [
        "luna"
        ],
        "origin": "user",
        "issuedAt": 4,
        "expiresAt": null,
        "fields": {
        "title": {
        "type": "text",
        "text": "Change a folder?"
        },
        "reason": {
        "type": "code",
        "code": "to save the report"
        },
        "paths": {
        "type": "code",
        "code": "/Users/ada/Documents"
        },
        "computer": {
        "type": "code",
        "code": "Studio"
        },
        "what": {
        "type": "text",
        "text": "Alpha wants its commands to write in your Documents folder."
        },
        "rule": {
        "type": "rows",
        "rows": [
        {
        "label": "kind",
        "value": "other"
        },
        {
        "label": "target",
        "value": "access:write(/Users/ada/Documents)"
        },
        {
        "label": "bot",
        "value": "luna"
        },
        {
        "label": "computers",
        "value": "Studio"
        }
        ]
        }
        },
        "options": [
        {
        "id": "approve",
        "kind": "approve",
        "label": "Allow"
        },
        {
        "id": "always",
        "kind": "approve",
        "label": "Always allow",
        "remember": "always"
        },
        {
        "id": "deny",
        "kind": "deny",
        "label": "Deny"
        }
        ],
        "say": {
        "ask": "Change a folder?",
        "labels": {
        "title": "Request",
        "reason": "Why",
        "paths": "Files",
        "computer": "Environment",
        "what": "Tool",
        "rule": "What Always keeps"
        },
        "always": "Always: Alpha may let its commands change …/ada/Documents on Studio",
        "said": [
        "rule",
        "title"
        ]
        },
        "hash": "0000000000000000000000000000000000000000000000000000000000000004"
        },
        {
        "id": "card_kind0004",
        "kind": "tool",
        "computer": "Studio",
        "session": "s_alpha",
        "bot": "alpha",
        "ownedBy": [
        "moss",
        "alpha"
        ],
        "origin": "user",
        "issuedAt": 5,
        "expiresAt": null,
        "fields": {
        "title": {
        "type": "text",
        "text": "Use a website?"
        },
        "what": {
        "type": "text",
        "text": "Alpha wants to click and type on example.com."
        },
        "detail": {
        "type": "code",
        "code": "{\n  \"verb\": \"click\",\n  \"ref\": \"e1\"\n}",
        "language": "json"
        },
        "computer": {
        "type": "code",
        "code": "Studio"
        },
        "rule": {
        "type": "rows",
        "rows": [
        {
        "label": "kind",
        "value": "plugin-tool"
        },
        {
        "label": "target",
        "value": "mcp__browser__Browser@moss/browser(example.com)"
        },
        {
        "label": "bot",
        "value": "alpha"
        },
        {
        "label": "computers",
        "value": "Studio"
        }
        ]
        }
        },
        "options": [
        {
        "id": "approve",
        "kind": "approve",
        "label": "Allow"
        },
        {
        "id": "always",
        "kind": "approve",
        "label": "Always allow",
        "remember": "always"
        },
        {
        "id": "deny",
        "kind": "deny",
        "label": "Deny"
        }
        ],
        "say": {
        "ask": "Use a website?",
        "labels": {
        "title": "Request",
        "what": "Tool",
        "detail": "What it is given",
        "computer": "Environment",
        "command": "Command",
        "rule": "What Always keeps"
        },
        "always": "Always: Alpha may click and type on example.com on Studio",
        "said": [
        "computer",
        "rule",
        "title"
        ]
        },
        "hash": "0000000000000000000000000000000000000000000000000000000000000005"
        },
        {
        "id": "card_kind0005",
        "kind": "tool",
        "computer": "Studio",
        "session": "s_alpha",
        "bot": "alpha",
        "ownedBy": [
        "cook"
        ],
        "origin": "user",
        "issuedAt": 6,
        "expiresAt": null,
        "fields": {
        "title": {
        "type": "text",
        "text": "Use Notes?"
        },
        "what": {
        "type": "text",
        "text": "Alpha wants to add a note called Pasta."
        },
        "detail": {
        "type": "code",
        "code": "{\n  \"title\": \"Pasta\",\n  \"tags\": [\n    \"food\",\n    \"fast\"\n  ],\n  \"when\": {\n    \"day\": 3,\n    \"repeat\": true\n  }\n}",
        "language": "json"
        },
        "computer": {
        "type": "code",
        "code": "Studio"
        },
        "rule": {
        "type": "rows",
        "rows": [
        {
        "label": "kind",
        "value": "plugin-tool"
        },
        {
        "label": "target",
        "value": "mcp__notes__add"
        },
        {
        "label": "bot",
        "value": "cook"
        },
        {
        "label": "computers",
        "value": "Studio"
        }
        ]
        },
        "more": {
        "type": "code",
        "code": "mcp__notes__add"
        }
        },
        "options": [
        {
        "id": "approve",
        "kind": "approve",
        "label": "Allow"
        },
        {
        "id": "always",
        "kind": "approve",
        "label": "Always allow",
        "remember": "always"
        },
        {
        "id": "deny",
        "kind": "deny",
        "label": "Deny"
        }
        ],
        "say": {
        "ask": "Use Notes?",
        "labels": {
        "title": "Request",
        "what": "Tool",
        "detail": "What it is given",
        "computer": "Environment",
        "rule": "What Always keeps",
        "more": "Tool"
        },
        "always": "Always: Alpha may use add from notes on Studio, whatever it is given",
        "said": [
        "computer",
        "rule",
        "title"
        ]
        },
        "hash": "0000000000000000000000000000000000000000000000000000000000000006"
        },
        {
        "id": "card_kind0006",
        "kind": "tool",
        "computer": "Studio",
        "session": "s_alpha",
        "bot": "alpha",
        "ownedBy": [
        "cook"
        ],
        "origin": "user",
        "issuedAt": 7,
        "expiresAt": null,
        "fields": {
        "title": {
        "type": "text",
        "text": "Start OpenCode?"
        },
        "what": {
        "type": "text",
        "text": "Alpha wants it to write a short poem about cooking pasta."
        },
        "detail": {
        "type": "code",
        "code": "Write a short, fun file called hello_kitchen.md in the current folder containing a 5-line poem about cooking pasta, then reply with one sentence confirming it's done and which model you are.",
        "language": "text"
        },
        "computer": {
        "type": "code",
        "code": "Studio"
        },
        "rule": {
        "type": "rows",
        "rows": [
        {
        "label": "kind",
        "value": "tool"
        },
        {
        "label": "target",
        "value": "Start opencode"
        },
        {
        "label": "bot",
        "value": "cook"
        },
        {
        "label": "computers",
        "value": "Studio"
        }
        ]
        },
        "more": {
        "type": "text",
        "text": "A coding agent works outside MOSS's sandbox."
        }
        },
        "options": [
        {
        "id": "approve",
        "kind": "approve",
        "label": "Allow"
        },
        {
        "id": "always",
        "kind": "approve",
        "label": "Always allow",
        "remember": "always"
        },
        {
        "id": "deny",
        "kind": "deny",
        "label": "Deny"
        }
        ],
        "say": {
        "ask": "Start OpenCode?",
        "labels": {
        "title": "Request",
        "what": "Good to know",
        "detail": "What it is asked to do",
        "computer": "Environment",
        "rule": "What Always keeps",
        "more": "Good to know"
        },
        "always": "Always: Alpha may start OpenCode on Studio",
        "said": [
        "computer",
        "rule",
        "title"
        ]
        },
        "hash": "0000000000000000000000000000000000000000000000000000000000000007"
        },
        {
        "id": "card_kind0007",
        "kind": "tool",
        "computer": "Studio",
        "session": "s_alpha",
        "bot": "alpha",
        "ownedBy": [
        "alpha"
        ],
        "origin": "bot",
        "issuedAt": 8,
        "expiresAt": null,
        "access": "app",
        "accessRow": "opensky:com.apple.TextEdit",
        "fields": {
        "computer": {
        "type": "text",
        "text": "Studio"
        },
        "title": {
        "type": "text",
        "text": "Use TextEdit?"
        },
        "what": {
        "type": "text",
        "text": "Alpha wants to use this app on Studio."
        }
        },
        "options": [
        {
        "id": "always",
        "kind": "approve",
        "label": "Always allow"
        },
        {
        "id": "session",
        "kind": "approve",
        "label": "Allow until MOSS restarts",
        "more": true
        },
        {
        "id": "once",
        "kind": "approve",
        "label": "Allow once",
        "more": true
        },
        {
        "id": "refuse",
        "kind": "deny",
        "label": "Refuse",
        "more": true
        }
        ],
        "say": {
        "ask": "Use TextEdit?",
        "labels": {
        "computer": "Environment",
        "title": "Request"
        },
        "always": "Always allow counts for all bots and agents.",
        "said": [
        "computer",
        "title"
        ]
        },
        "hash": "0000000000000000000000000000000000000000000000000000000000000008"
        },
        {
        "id": "card_kind0008",
        "kind": "tool",
        "computer": "Studio",
        "session": "s_alpha",
        "bot": "alpha",
        "ownedBy": [
        "cook"
        ],
        "origin": "user",
        "issuedAt": 9,
        "expiresAt": null,
        "fields": {
        "title": {
        "type": "text",
        "text": "Send a saved secret?"
        },
        "detail": {
        "type": "rows",
        "rows": [
        {
        "label": "Secret",
        "value": "mail"
        }
        ]
        },
        "command": {
        "type": "code",
        "code": "https://example.com/in"
        },
        "what": {
        "type": "text",
        "text": "Alpha wants to send your secret mail to this address."
        }
        },
        "options": [
        {
        "id": "approve",
        "kind": "approve",
        "label": "Send"
        },
        {
        "id": "deny",
        "kind": "deny",
        "label": "Don't send"
        }
        ],
        "say": {
        "ask": "Send a saved secret?",
        "labels": {
        "title": "Request",
        "detail": "Which secret",
        "command": "Address"
        },
        "said": [
        "title"
        ]
        },
        "hash": "0000000000000000000000000000000000000000000000000000000000000009"
        },
        {
        "id": "card_kind0009",
        "kind": "plugin-ok",
        "computer": null,
        "pluginId": "notes",
        "origin": "user",
        "issuedAt": 10,
        "expiresAt": null,
        "fields": {
        "title": {
        "type": "text",
        "text": "Turn on a plugin?"
        },
        "what": {
        "type": "text",
        "text": "Alpha wants to turn on Notes, which adds notes and keeps them."
        },
        "source": {
        "type": "text",
        "text": "From the folder you picked"
        },
        "reason": {
        "type": "rows",
        "rows": [
        {
        "label": "Wanted by",
        "value": "The bot Alpha",
        "name": true
        }
        ]
        },
        "more": {
        "type": "list",
        "items": [
        "It adds a tool: Add a note.",
        "It reads and keeps its own data."
        ]
        }
        },
        "options": [
        {
        "id": "approve",
        "kind": "approve",
        "label": "Turn on"
        },
        {
        "id": "deny",
        "kind": "deny",
        "label": "Don't"
        }
        ],
        "say": {
        "ask": "Turn on a plugin?",
        "labels": {
        "title": "Request",
        "what": "What it asks",
        "source": "From",
        "reason": "Why",
        "more": "Good to know"
        },
        "said": [
        "title"
        ]
        },
        "hash": "000000000000000000000000000000000000000000000000000000000000000a",
        "session": "s_alpha",
        "bot": "alpha"
        },
        {
        "id": "card_kind0010",
        "kind": "confirm",
        "computer": null,
        "session": "s_alpha",
        "bot": "alpha",
        "origin": "bot",
        "issuedAt": 11,
        "expiresAt": null,
        "fields": {
        "title": {
        "type": "text",
        "text": "Make a new bot?"
        },
        "what": {
        "type": "text",
        "text": "Alpha wants to make Scout, a bot that finds things."
        },
        "source": {
        "type": "code",
        "code": "alpha"
        },
        "detail": {
        "type": "rows",
        "rows": [
        {
        "label": "Name",
        "value": "Scout"
        },
        {
        "label": "Model",
        "value": "acme/large"
        },
        {
        "label": "Face",
        "value": "drop, capsule"
        }
        ]
        },
        "command": {
        "type": "code",
        "code": "Find things.",
        "language": "markdown"
        },
        "more": {
        "type": "text",
        "text": "A bot of yours wants to make a new bot. A yes makes it, with these instructions and one conversation of its own; the bot that made it can then change its instructions."
        }
        },
        "options": [
        {
        "id": "approve",
        "kind": "approve",
        "label": "Make"
        },
        {
        "id": "deny",
        "kind": "deny",
        "label": "Don't"
        }
        ],
        "say": {
        "ask": "Make a new bot?",
        "labels": {
        "title": "Request",
        "what": "What it asks",
        "source": "Asked by",
        "detail": "The new bot",
        "command": "Its instructions",
        "more": "Good to know"
        },
        "said": [
        "title"
        ]
        },
        "hash": "000000000000000000000000000000000000000000000000000000000000000b"
        },
        {
        "id": "card_kind0011",
        "kind": "change",
        "computer": null,
        "session": "s_alpha",
        "bot": "alpha",
        "ownedBy": [
        "cook"
        ],
        "origin": "bot",
        "issuedAt": 12,
        "expiresAt": null,
        "change": "core-setting",
        "fields": {
        "title": {
        "type": "text",
        "text": "Change a setting?"
        },
        "detail": {
        "type": "rows",
        "rows": [
        {
        "label": "Environment",
        "value": "Studio",
        "name": true
        },
        {
        "label": "Setting",
        "value": "Appearance",
        "name": true
        },
        {
        "label": "Now",
        "value": "Match the system",
        "name": true
        },
        {
        "label": "To",
        "value": "Dark",
        "name": true
        }
        ]
        },
        "reason": {
        "type": "rows",
        "rows": [
        {
        "label": "Wanted by",
        "value": "The bot Alpha",
        "name": true
        }
        ]
        },
        "what": {
        "type": "text",
        "text": "Alpha wants to change Appearance to Dark."
        }
        },
        "options": [
        {
        "id": "approve",
        "kind": "approve",
        "label": "Change"
        },
        {
        "id": "deny",
        "kind": "deny",
        "label": "Don't"
        }
        ],
        "say": {
        "ask": "Change a setting?",
        "labels": {
        "title": "Request",
        "detail": "Details",
        "reason": "Why"
        },
        "said": [
        "title"
        ]
        },
        "hash": "000000000000000000000000000000000000000000000000000000000000000c"
        },
        {
        "id": "card_kind0012",
        "kind": "change",
        "computer": null,
        "origin": "user",
        "issuedAt": 13,
        "expiresAt": null,
        "change": "bot-delete",
        "fields": {
        "title": {
        "type": "text",
        "text": "Delete a bot?"
        },
        "what": {
        "type": "text",
        "text": "Alpha wants to delete Fern for good. It can't be undone."
        },
        "detail": {
        "type": "rows",
        "rows": [
        {
        "label": "The bot",
        "value": "Fern"
        },
        {
        "label": "Its id",
        "value": "fern"
        }
        ]
        },
        "reason": {
        "type": "rows",
        "rows": [
        {
        "label": "Wanted by",
        "value": "The bot Alpha",
        "name": true
        }
        ]
        },
        "more": {
        "type": "text",
        "text": "This deletes the bot from this environment for good. It can't be undone. Archive keeps it instead."
        }
        },
        "options": [
        {
        "id": "approve",
        "kind": "approve",
        "label": "Delete"
        },
        {
        "id": "deny",
        "kind": "deny",
        "label": "Keep"
        }
        ],
        "say": {
        "ask": "Delete a bot?",
        "labels": {
        "title": "Request",
        "what": "What it asks",
        "detail": "Details",
        "reason": "Why",
        "more": "Good to know"
        },
        "said": [
        "title"
        ]
        },
        "hash": "000000000000000000000000000000000000000000000000000000000000000d",
        "session": "s_alpha",
        "bot": "alpha"
        },
        {
        "id": "card_kind0013",
        "kind": "change",
        "computer": "Studio",
        "bot": "alpha",
        "ownedBy": [
        "cook"
        ],
        "origin": "user",
        "issuedAt": 14,
        "expiresAt": null,
        "change": "routine-level",
        "fields": {
        "title": {
        "type": "text",
        "text": "Let a routine do more?"
        },
        "what": {
        "type": "text",
        "text": "Alpha wants Morning to run fully automatic."
        },
        "detail": {
        "type": "rows",
        "rows": [
        {
        "label": "The routine",
        "value": "Morning",
        "name": true
        }
        ]
        },
        "computer": {
        "type": "text",
        "text": "Studio"
        },
        "command": {
        "type": "code",
        "code": "# Morning\n\nRead the news.",
        "language": "markdown"
        }
        },
        "options": [
        {
        "id": "approve",
        "kind": "approve",
        "label": "Allow"
        },
        {
        "id": "deny",
        "kind": "deny",
        "label": "Deny"
        }
        ],
        "say": {
        "ask": "Let a routine do more?",
        "labels": {
        "title": "Request",
        "what": "What it asks",
        "detail": "Which one",
        "computer": "Environment",
        "command": "What it does"
        },
        "said": [
        "title"
        ]
        },
        "hash": "000000000000000000000000000000000000000000000000000000000000000e",
        "session": "s_alpha"
        },
        {
        "id": "card_kind0014",
        "kind": "change",
        "computer": null,
        "origin": "user",
        "issuedAt": 15,
        "expiresAt": null,
        "change": "device-revoke",
        "fields": {
        "title": {
        "type": "text",
        "text": "Remove a device?"
        },
        "what": {
        "type": "text",
        "text": "Studio wants to remove Old phone from your devices."
        },
        "detail": {
        "type": "rows",
        "rows": [
        {
        "label": "The device to remove",
        "value": "Old phone",
        "name": true
        },
        {
        "label": "Asked by",
        "value": "Studio",
        "name": true
        }
        ]
        }
        },
        "options": [
        {
        "id": "approve",
        "kind": "approve",
        "label": "Remove"
        },
        {
        "id": "deny",
        "kind": "deny",
        "label": "Keep"
        }
        ],
        "say": {
        "ask": "Remove a device?",
        "labels": {
        "title": "Request",
        "what": "What it asks",
        "detail": "Details"
        },
        "said": [
        "title"
        ]
        },
        "hash": "000000000000000000000000000000000000000000000000000000000000000f",
        "session": "s_alpha",
        "bot": "alpha"
        },
        {
        "id": "card_kind0015",
        "kind": "change",
        "computer": null,
        "session": "s_alpha",
        "bot": "alpha",
        "ownedBy": [
        "cook"
        ],
        "origin": "user",
        "issuedAt": 16,
        "expiresAt": null,
        "change": "local-model",
        "fields": {
        "title": {
        "type": "text",
        "text": "Use the local model?"
        },
        "what": {
        "type": "text",
        "text": "There's no internet. LFM3-VL 2B answers until it's back."
        }
        },
        "options": [
        {
        "id": "wait",
        "kind": "deny",
        "label": "Wait"
        },
        {
        "id": "allow",
        "kind": "approve",
        "label": "Allow"
        }
        ],
        "say": {
        "ask": "Use the local model?",
        "labels": {
        "title": "Request",
        "what": "What it asks"
        },
        "said": [
        "title"
        ]
        },
        "hash": "0000000000000000000000000000000000000000000000000000000000000010"
        }
        ]
        """#
}
#endif
