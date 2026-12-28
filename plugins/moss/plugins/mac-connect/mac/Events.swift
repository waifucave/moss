// Calendar and Reminders, by EventKit: whatever accounts the person has in macOS (iCloud, Google, Outlook, Exchange) are in it already.
import EventKit

let store = EKEventStore()

private func calendars(_ type: EKEntityType, _ a: Args, _ key: String) throws -> [EKCalendar]? {
    guard let name = a.text(key) else { return nil }
    let found = store.calendars(for: type).filter { $0.calendarIdentifier == name || $0.title.localizedCaseInsensitiveCompare(name) == .orderedSame }
    if found.isEmpty { throw Refused("There is no \(type == .event ? "calendar" : "list") named “\(name)” on this Mac.", why: "no-calendar") }
    return found
}
private func said(_ c: EKCalendar) -> [String: Any] { ["id": c.calendarIdentifier, "name": c.title, "account": c.source?.title ?? "", "canChange": c.allowsContentModifications] }
private func saved(_ what: () throws -> Void) throws { do { try what() } catch { store.reset(); throw Refused("macOS didn't save it: \(error.localizedDescription)") } }

private func said(_ e: EKEvent) -> [String: Any] {
    var o: [String: Any] = ["id": e.eventIdentifier ?? "", "title": e.title ?? "", "calendar": e.calendar?.title ?? "", "allDay": e.isAllDay,
                            "start": (e.isAllDay ? When.day(e.startDate) : When.say(e.startDate)) ?? "", "end": (e.isAllDay ? When.day(e.endDate) : When.say(e.endDate)) ?? ""]
    if let l = e.location, !l.isEmpty { o["where"] = l }
    if let n = e.notes, !n.isEmpty { o["notes"] = cut(n, 2_000) }
    if let u = e.url { o["url"] = u.absoluteString }
    if e.hasRecurrenceRules { o["repeats"] = true }
    if e.status == .canceled { o["cancelled"] = true }
    if e.attendees?.first(where: \.isCurrentUser)?.participantStatus == .declined { o["declined"] = true }
    if let p = e.attendees, !p.isEmpty { o["people"] = p.prefix(50).map { $0.name ?? $0.url.absoluteString } }
    return o
}
/// The event an id names; of one that repeats, the time that begins at `starts`.
private func event(_ a: Args) throws -> EKEvent {
    let id = try a.must("id")
    if let at = try a.date("starts") {
        let near = store.events(matching: store.predicateForEvents(withStart: at.addingTimeInterval(-86_400), end: at.addingTimeInterval(86_400), calendars: nil))
        if let e = near.first(where: { $0.eventIdentifier == id && (abs($0.startDate.timeIntervalSince(at)) < 60 || $0.isAllDay) }) { return e }
    }
    guard let e = store.event(withIdentifier: id) else { throw Refused("That event isn't in the calendar any more.") }
    return e
}
private func write(_ a: Args, on e: EKEvent) throws {
    if let t = a.text("title") { e.title = t }
    if let c = try calendars(.event, a, "calendar") { guard let to = c.first(where: \.allowsContentModifications) else { throw Refused("That calendar can only be read.") }; e.calendar = to }
    if let s = try a.date("start") {
        let long = e.startDate == nil ? 3_600 : e.endDate.timeIntervalSince(e.startDate)
        e.isAllDay = a.flag("allDay") ?? When.isDay(a.text("start"))
        e.startDate = s
        e.endDate = try a.date("end") ?? s.addingTimeInterval(e.isAllDay ? 0 : long)
    } else if let end = try a.date("end") { e.endDate = end }
    if e.endDate < e.startDate { throw Refused("It would end before it begins.") }
    if let l = a["where"] as? String { e.location = l }
    if let n = a["notes"] as? String { e.notes = n }
    if let m = (a["remindMinutesBefore"] as? NSNumber)?.doubleValue { e.alarms = [EKAlarm(relativeOffset: -m * 60)] }
}

let calendarCalls: [String: Call] = [
    "calendar.calendars": { _ in ["calendars": store.calendars(for: .event).map { said($0) }] },
    "calendar.events": { a in
        let day = Calendar.current.startOfDay(for: Date())
        let from = try a.date("from") ?? day
        var to = try a.date("to") ?? from.addingTimeInterval(7 * 86_400)
        if When.isDay(a.text("to")) { to = to.addingTimeInterval(86_400) }
        if to <= from { throw Refused("`to` is before `from`.") }
        // (EventKit looks at four years at most.)
        to = min(to, from.addingTimeInterval(4 * 365 * 86_400))
        var found = store.events(matching: store.predicateForEvents(withStart: from, end: to, calendars: try calendars(.event, a, "calendar")))
        if let q = a.text("words") { found = found.filter { e in [e.title, e.location, e.notes].contains { $0?.localizedCaseInsensitiveContains(q) == true } } }
        let most = a.number("most", 50, most: 200)
        found.sort { $0.startDate < $1.startDate }
        return ["events": found.prefix(most).map { said($0) }, "more": max(0, found.count - most)]
    },
    "calendar.watch": { a in Changes.shared.wait(since: a.text("since"), seconds: 40) },
    "calendar.add": { a in
        let e = EKEvent(eventStore: store)
        _ = try a.must("title"); _ = try a.must("start")
        guard let c = store.defaultCalendarForNewEvents ?? store.calendars(for: .event).first(where: \.allowsContentModifications) else { throw Refused("There is no calendar on this Mac that can be written to.") }
        e.calendar = c
        try write(a, on: e)
        try saved { try store.save(e, span: .thisEvent, commit: true) }
        return said(e)
    },
    "calendar.change": { a in
        let e = try event(a)
        guard e.calendar?.allowsContentModifications == true else { throw Refused("That calendar can only be read.") }
        try write(a, on: e)
        try saved { try store.save(e, span: a.flag("following") == true ? .futureEvents : .thisEvent, commit: true) }
        return said(e)
    },
    "calendar.delete": { a in
        let e = try event(a), was = said(e)
        try saved { try store.remove(e, span: a.flag("following") == true ? .futureEvents : .thisEvent, commit: true) }
        return ["deleted": was]
    },
]

private func said(_ r: EKReminder) -> [String: Any] {
    var o: [String: Any] = ["id": r.calendarItemIdentifier, "title": r.title ?? "", "list": r.calendar?.title ?? "", "done": r.isCompleted]
    if let c = r.dueDateComponents, let d = Calendar.current.date(from: c) { o["due"] = c.hour == nil ? When.day(d) : When.say(d) }
    if let n = r.notes, !n.isEmpty { o["notes"] = cut(n, 2_000) }
    if r.priority > 0 { o["priority"] = r.priority < 5 ? "high" : r.priority == 5 ? "medium" : "low" }
    return o
}
private func reminder(_ a: Args) throws -> EKReminder {
    guard let r = store.calendarItem(withIdentifier: try a.must("id")) as? EKReminder else { throw Refused("That reminder isn't there any more.") }
    return r
}
private func write(_ a: Args, on r: EKReminder) throws {
    if let t = a.text("title") { r.title = t }
    if let c = try calendars(.reminder, a, "list") { r.calendar = c[0] }
    if let n = a["notes"] as? String { r.notes = n }
    if let d = a.flag("done") { r.isCompleted = d }
    if let due = try a.date("due") {
        let day = When.isDay(a.text("due"))
        r.dueDateComponents = Calendar.current.dateComponents(day ? [.year, .month, .day] : [.year, .month, .day, .hour, .minute], from: due)
        r.alarms = day ? nil : [EKAlarm(absoluteDate: due)]
    }
}
let reminderCalls: [String: Call] = [
    "reminders.lists": { _ in ["lists": store.calendars(for: .reminder).map { said($0) }] },
    "reminders.find": { a in
        let lists = try calendars(.reminder, a, "list"), wait = DispatchSemaphore(value: 0)
        var found: [EKReminder] = []
        store.fetchReminders(matching: store.predicateForReminders(in: lists)) { found = $0 ?? []; wait.signal() }
        if wait.wait(timeout: .now() + 30) == .timedOut { throw Refused("Reminders took too long to answer.") }
        if a.flag("done") != nil || a.flag("all") != true { let d = a.flag("done") ?? false; found = found.filter { $0.isCompleted == d } }
        if let q = a.text("words") { found = found.filter { r in [r.title, r.notes].contains { $0?.localizedCaseInsensitiveContains(q) == true } } }
        let at = { (r: EKReminder) in r.dueDateComponents.flatMap { Calendar.current.date(from: $0) } ?? .distantFuture }
        found.sort { at($0) < at($1) }
        let most = a.number("most", 50, most: 200)
        return ["reminders": found.prefix(most).map { said($0) }, "more": max(0, found.count - most)]
    },
    "reminders.add": { a in
        let r = EKReminder(eventStore: store)
        _ = try a.must("title")
        guard let c = store.defaultCalendarForNewReminders() ?? store.calendars(for: .reminder).first else { throw Refused("There is no reminders list on this Mac.") }
        r.calendar = c
        try write(a, on: r)
        try saved { try store.save(r, commit: true) }
        return said(r)
    },
    "reminders.change": { a in let r = try reminder(a); try write(a, on: r); try saved { try store.save(r, commit: true) }; return said(r) },
    "reminders.delete": { a in let r = try reminder(a), was = said(r); try saved { try store.remove(r, commit: true) }; return ["deleted": was] },
]
