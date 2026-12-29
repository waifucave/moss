import XCTest
@testable import MossPhoneKit

/// A coding routine set up on the phone with what the desktop's form offers.
@MainActor
final class CodeRoutineFormTests: XCTestCase {
    private func page(_ schedule: String, backend: String = "moss-code", model: String? = nil) -> CodeSchedulePage {
        var row = CodeSchedule(id: "r_a", computer: "Studio", name: "Review", schedule: schedule, backend: backend, root: "home/Studio/shop", state: "active")
        row.model = model
        return CodeSchedulePage(routine: row, instructions: "Look it over", runs: [])
    }

    func testAnOldLineIsReadAsThePlainChoiceItIsAndStaysAsItWasWritten() {
        let client = FakeEngineClient(scenario: .work)
        for (line, every) in [("every 1h", CodeRoutineForm.Every.hour), ("0 * * * *", .hour), ("30 7 * * *", .day), ("0 9 * * 1-5", .weekdays), ("15 18 * * 0", .week), ("every 2h", .own), ("0 9 1 * *", .own), ("0 9 * * 1,3", .own)] {
            let form = CodeRoutineForm(client, original: page(line))
            XCTAssertEqual(form.every, every, line)
            XCTAssertEqual(form.draft.schedule, line)
            XCTAssertFalse(form.canSave, "nothing is changed yet")
        }
        let week = CodeRoutineForm(client, original: page("15 18 * * 0"))
        XCTAssertEqual([week.hour, week.minute, week.day], [18, 15, 0])
    }

    func testEachChoiceWritesTheLineTheEngineKeeps() {
        let form = CodeRoutineForm(FakeEngineClient(scenario: .work), original: nil)
        XCTAssertEqual(form.every, .weekdays)
        form.at(8, 5); XCTAssertEqual(form.draft.schedule, "5 8 * * 1-5")
        form.choose(.day); XCTAssertEqual(form.draft.schedule, "5 8 * * *")
        form.choose(.week); form.on(3); XCTAssertEqual(form.draft.schedule, "5 8 * * 3")
        form.choose(.own); XCTAssertEqual(form.own, "5 8 * * 3", "one's own line begins with what was chosen")
        form.write(" every 2h "); XCTAssertEqual(form.draft.schedule, "every 2h")
        form.choose(.hour); XCTAssertEqual(form.draft.schedule, "0 * * * *")
    }

    func testANewOneBeginsWithTheEnvironmentsAgentModelAndFolder() async throws {
        let client = FakeEngineClient(scenario: .work)
        let hosts = await client.hosts()
        let linked = try XCTUnwrap(hosts.first(where: \.isActive)?.name)
        let form = CodeRoutineForm(client, original: nil, used: ["home/\(linked)/shop", "home/Elsewhere/shop"])
        await form.load()
        XCTAssertEqual(form.draft.computer, linked)
        XCTAssertTrue(form.folders.contains("home/\(linked)/shop"))
        XCTAssertFalse(form.folders.contains("home/Elsewhere/shop"))
        XCTAssertEqual(form.draft.root, form.folders.first)
        XCTAssertTrue(form.agents?.contains { $0.id == form.draft.backend } == true)
        XCTAssertFalse(form.canSave, "it needs its name and its words")
        form.draft.name = "Review"; form.draft.instructions = "Look it over"
        XCTAssertTrue(form.canSave)
        let saved = await form.save()
        XCTAssertTrue(saved)
        let kept = try await client.codeSchedules()
        XCTAssertEqual(kept.routines.first { $0.name == "Review" }?.schedule, "0 9 * * 1-5")
        // Another environment has its own folder.
        await form.move(to: "Elsewhere")
        XCTAssertEqual(form.draft.root, "home/Elsewhere/shop")
    }

    func testAnotherAgentBringsItsModelsAndTheEffortStaysWhereTheModelHasIt() async throws {
        let form = CodeRoutineForm(FakeEngineClient(scenario: .work), original: nil)
        await form.load()
        for agent in try XCTUnwrap(form.agents) {
            await form.choose(agent: agent.id)
            XCTAssertEqual(form.draft.backend, agent.id)
            guard let options = form.options, !options.models.isEmpty else { XCTAssertEqual(form.draft.model, ""); continue }
            XCTAssertTrue(options.models.contains { $0.id == form.draft.model })
            for model in options.models {
                form.choose(model: model.id)
                XCTAssertTrue(model.efforts.isEmpty ? form.draft.effort.isEmpty : model.efforts.contains(form.draft.effort), model.id)
            }
        }
    }

    func testOneThatExistsKeepsWhatItHasAlsoWhereItIsntOffered() async throws {
        let form = CodeRoutineForm(FakeEngineClient(scenario: .work), original: page("every 1h", backend: "gone-agent", model: "gone-model"))
        await form.load()
        XCTAssertEqual([form.draft.backend, form.draft.model, form.draft.computer], ["gone-agent", "gone-model", "Studio"])
        await form.move(to: "Elsewhere")
        XCTAssertEqual(form.draft.computer, "Studio", "its environment runs it")
        XCTAssertFalse(form.canSave)
        form.choose(.day)
        XCTAssertTrue(form.canSave)
    }

    func testARoutineWithNoModelSaysTheAgentsUsualOne() {
        let client = FakeEngineClient(scenario: .work)
        XCTAssertEqual(CodeRoutineForm(client, original: page("every 1h")).unlisted, phoneText("Default"))
        XCTAssertEqual(CodeRoutineForm(client, original: page("every 1h", model: "gone-model")).unlisted, "gone-model")
    }

    func testWhyARoutineIsntKeptIsSaidInThePhonesLanguage() throws {
        let store = try XCTUnwrap(UserDefaults(suiteName: "code-routine-words"))
        defer { store.removePersistentDomain(forName: "code-routine-words") }
        let japanese = PhoneWords(defaults: store)
        japanese.choose("ja")
        for said in ["A coding routine runs every five minutes at most.", "MOSS can't read when this should run.", "There is a routine named {0} on {1} already."] {
            XCTAssertNotEqual(japanese.text(said), said)
        }
        XCTAssertEqual(routineWords("There is a routine named check the shop on Studio already."), phoneText("There is a routine named {0} on {1} already.", "check the shop", "Studio"))
        XCTAssertEqual(routineWords("Something else."), "Something else.")
    }
}
