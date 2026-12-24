import Foundation

#if DEBUG
/// A coding session that went on while the person was away: they had seen it up to `newRepliesSeen`, two answers came since.
extension SampleData {
    static let newRepliesSeen: Int64 = 9
    static let newReplies: [ChatMessage] = [
        ChatMessage(id: "c1#2", role: .user, text: "Split the settings page into one form per section, and keep its tests green.", at: ago(1800)),
        ChatMessage(id: "c1#5", role: .agent, text: "I read the page first. It draws every section itself, saves them all with one button, and its tests press that button.\n\nSo I'll go section by section: each gets its own form and saves by itself, and the tests follow the section they are about.\n\nThe order stays as it is now: appearance, notifications, keys, devices. Nothing a person set is lost on the way.", at: ago(1500)),
        ChatMessage(id: "c1#7", role: .agent, text: "Appearance holds the theme, the text size and the person's shard. The theme and the size apply as soon as they are picked, so that form needs no button; only the shard has one, since it is made in steps.\n\nNotifications is a list of switches. Each one saves by itself, and one that couldn't be saved goes back to where it was and says so under it.\n\nKeys keeps what it does today: a key is typed once, never shown again, and removing one asks first.\n\nDevices is mostly a list. Renaming saves when the field is left; removing keeps its card.", at: ago(1200)),
        ChatMessage(id: "c1#9", role: .agent, text: "Appearance and notifications are forms of their own now. Their 18 tests pass.\n\nKeys is next. It asks before it removes one, so its form keeps that question.\n\nWhat I left alone: the words on the page, the order of the sections, and where each setting is stored. The old page's tests now press the switch or the field they are about, so a section that breaks says so by its own name.\n\nDevices comes last, since its card is shared with the phones.", at: ago(900)),
        ChatMessage(id: "c1#14", role: .agent, text: "Keys and devices are done too. All 42 tests pass.\n\nThe old page file is no longer used by anything, so I removed it.", at: ago(300)),
        ChatMessage(id: "c1#19", role: .agent, text: "One thing to know: the old page saved a section even when nothing in it had changed. The new forms save only what you change.", at: ago(120)),
    ]
}
#endif
