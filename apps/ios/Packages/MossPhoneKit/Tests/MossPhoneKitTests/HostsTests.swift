import Foundation
import XCTest
@testable import MossPhoneKit

/// Unit tests for multiple paired hosts on iPhone (MOSS and MOSS Code).
@MainActor
final class HostsTests: XCTestCase {
    func testRemovalUsesTheConfirmedRowAfterTheDialogClosed() async throws {
        let settings = SettingsModel(client: FakeEngineClient(scenario: .multiHost), app: .moss)
        await settings.load()
        let other = try XCTUnwrap(settings.hosts.first { !$0.isActive })
        settings.requestRemoveHost(other)
        let pressed = try XCTUnwrap(settings.confirmingRemoveHost)
        settings.cancelRemoveHost()
        let cancelled = await settings.confirmRemoveHost()
        XCTAssertNil(cancelled)
        XCTAssertEqual(settings.hosts.count, 2)
        settings.requestRemoveHost(other)
        settings.cancelRemoveHost()
        let removed = await settings.confirmRemoveHost(id: pressed.id)
        XCTAssertEqual(removed?.removedID, other.id)
        XCTAssertEqual(settings.hosts.map(\.name), ["Studio"])
        let twice = await settings.confirmRemoveHost(id: pressed.id)
        XCTAssertNil(twice)
    }

    func testUpgradeFromSinglePairingAppearsAsOnlyActiveHost() async {
        let client = FakeEngineClient(scenario: .idle)
        let settings = SettingsModel(client: client, app: .moss, version: "1.0 (1)")
        await settings.load()

        XCTAssertEqual(settings.hosts.count, 1)
        XCTAssertEqual(settings.hosts.first?.id, "default")
        XCTAssertEqual(settings.hosts.first?.name, "Studio")
        XCTAssertEqual(settings.hosts.first?.isActive, true)
        XCTAssertEqual(settings.computer?.id, "default")
        XCTAssertEqual(settings.computer?.name, "Studio")
        // Legacy pin/bar store keys are preserved for the upgraded single host ("default").
        XCTAssertEqual(DefaultsPinStore.key(forHost: "default"), DefaultsPinStore.defaultKey)
        XCTAssertNotEqual(DefaultsPinStore.key(forHost: "workstation"), DefaultsPinStore.defaultKey)
    }

    func testTwoHostsAreKeptCompletelyApart() async throws {
        let client = FakeEngineClient(scenario: .multiHost)
        let settings = SettingsModel(client: client, app: .moss, version: "1.0 (1)")
        await settings.load()

        XCTAssertEqual(settings.hosts.map(\.name), ["Studio", "Workstation"])
        XCTAssertEqual(settings.hosts.map(\.isActive), [true, false])

        // Active host Studio: bots, sessions, environments, settings, notices, cards.
        let studioBots = BotsListModel(client: client, store: MemoryPinStore())
        let studioSessions = SessionsListModel(client: client)
        let studioNotices = NoticesModel(client: client)
        let studioCards = CardsModel(client: client, app: .moss, now: { SampleData.now })
        await studioBots.load()
        await studioSessions.load()
        await studioNotices.load()
        await studioCards.load()

        XCTAssertTrue(studioBots.rows.map(\.bot.id).contains("alpha"))
        XCTAssertFalse(studioBots.rows.map(\.bot.id).contains("cedar"))
        XCTAssertTrue(studioSessions.sessions.map(\.id).contains("c1"))
        XCTAssertFalse(studioSessions.sessions.map(\.id).contains("w1"))
        XCTAssertEqual(settings.environments.map(\.computer), ["Studio", "Laptop"])
        XCTAssertEqual(studioNotices.notices.map(\.id), ["n3", "n2", "n1"])
        XCTAssertTrue(studioCards.cards.map(\.id).contains("card_0a1b2c3d"))
        XCTAssertFalse(studioCards.cards.map(\.id).contains("card_work0001"))

        // Switch to Workstation: nothing from Studio remains.
        let switched = await settings.switchHost(id: SampleData.secondHostID)
        XCTAssertEqual(switched?.id, SampleData.secondHostID)
        XCTAssertEqual(switched?.name, "Workstation")
        XCTAssertEqual(settings.hosts.map(\.isActive), [false, true])
        XCTAssertEqual(settings.environments.map(\.computer), ["Workstation"])
        XCTAssertEqual(settings.selectedEnvironment, "Workstation")

        let wsBots = BotsListModel(client: client, store: MemoryPinStore())
        let wsSessions = SessionsListModel(client: client)
        let wsNotices = NoticesModel(client: client)
        let wsCards = CardsModel(client: client, app: .moss, now: { SampleData.now })
        await wsBots.load()
        await wsSessions.load()
        await wsNotices.load()
        await wsCards.load()

        XCTAssertEqual(wsBots.rows.map(\.bot.id), ["cedar", "rowan"])
        XCTAssertFalse(wsBots.rows.map(\.bot.id).contains("alpha"))
        XCTAssertEqual(wsSessions.sessions.map(\.id), ["w1", "w2"])
        XCTAssertFalse(wsSessions.sessions.map(\.id).contains("c1"))
        XCTAssertEqual(wsNotices.notices.map(\.id), ["wn1"])
        XCTAssertEqual(wsCards.cards.map(\.id), ["card_work0001"])
        XCTAssertFalse(wsCards.cards.map(\.id).contains("card_0a1b2c3d"))
    }

    func testSwitchingHostsPreservesUnsentDraftPerHost() async throws {
        let client = FakeEngineClient(scenario: .multiHost)
        let drafts = HostDraftStore()
        // Use the same session id on both hosts to prove drafts are keyed by (host, session).
        let sharedSession = SessionRow(id: "shared-1", computer: "Studio", title: "Work", status: .idle, startedAt: 1, updatedAt: 1)
        let studioConv = ConversationModel(source: .session(sharedSession), client: client, hostID: "default", draftStore: drafts)
        studioConv.draft = "Draft for Studio"

        // Switch to Workstation and type a different draft on the same session id.
        _ = try await client.selectHost(id: SampleData.secondHostID)
        let wsConv = ConversationModel(source: .session(sharedSession), client: client, hostID: SampleData.secondHostID, draftStore: drafts)
        XCTAssertEqual(wsConv.draft, "", "Workstation must never see Studio's unsent draft")
        wsConv.draft = "Draft for Workstation"

        // Switch back to Studio: Studio's draft is restored intact.
        _ = try await client.selectHost(id: "default")
        let studioAgain = ConversationModel(source: .session(sharedSession), client: client, hostID: "default", draftStore: drafts)
        XCTAssertEqual(studioAgain.draft, "Draft for Studio")

        // Switch back to Workstation: Workstation's draft is still intact.
        let wsAgain = ConversationModel(source: .session(sharedSession), client: client, hostID: SampleData.secondHostID, draftStore: drafts)
        XCTAssertEqual(wsAgain.draft, "Draft for Workstation")

        // Clearing one host's drafts leaves the other host's drafts untouched.
        drafts.clear(host: SampleData.secondHostID)
        XCTAssertEqual(drafts.draft(host: SampleData.secondHostID, session: "shared-1"), "")
        XCTAssertEqual(drafts.draft(host: "default", session: "shared-1"), "Draft for Studio")
    }

    func testAddingAHostKeepsExistingHostsUntouched() async throws {
        let client = FakeEngineClient(scenario: .idle)
        let settings = SettingsModel(client: client, app: .moss, version: "1.0 (1)")
        await settings.load()
        XCTAssertEqual(settings.hosts.map(\.name), ["Studio"])

        // Run the existing pairing flow for a new host.
        let pairing = settings.pairingModelForAddHost()
        await pairing.scanned("moss-pair:host:Lab")
        guard case .confirming(let proposal) = pairing.step else {
            return XCTFail("Expected confirming step, got \(pairing.step)")
        }
        XCTAssertEqual(proposal.computer, "Lab")
        await pairing.confirm()
        guard case .paired(let added) = pairing.step else {
            return XCTFail("Expected paired step, got \(pairing.step)")
        }
        XCTAssertEqual(added.name, "Lab")
        await settings.hostAdded(added)

        XCTAssertEqual(settings.hosts.map(\.name), ["Studio", "Lab"])
        XCTAssertEqual(settings.hosts.map(\.isActive), [false, true])
        XCTAssertEqual(settings.computer?.name, "Lab")
        XCTAssertEqual(settings.environments.map(\.computer), ["Lab"])

        // Switching back to Studio proves Studio was untouched.
        let back = await settings.switchHost(id: "default")
        XCTAssertEqual(back?.name, "Studio")
        let studioBots = try await client.bots()
        XCTAssertTrue(studioBots.map(\.id).contains("alpha"))
    }

    func testRemovingInactiveHostLeavesActiveHostUntouched() async throws {
        let client = FakeEngineClient(scenario: .multiHost)
        let settings = SettingsModel(client: client, app: .moss, version: "1.0 (1)")
        await settings.load()

        let inactive = try XCTUnwrap(settings.hosts.first(where: { !$0.isActive }))
        XCTAssertEqual(inactive.name, "Workstation")

        settings.requestRemoveHost(inactive)
        XCTAssertEqual(settings.confirmingRemoveHost?.id, inactive.id)
        let result = await settings.confirmRemoveHost()
        XCTAssertNil(settings.confirmingRemoveHost)
        XCTAssertEqual(result?.removedID, inactive.id)
        XCTAssertEqual(result?.switched, false)
        XCTAssertEqual(result?.nextActive?.name, "Studio")

        XCTAssertEqual(settings.hosts.map(\.name), ["Studio"])
        XCTAssertEqual(settings.hosts.map(\.isActive), [true])
        XCTAssertEqual(settings.computer?.name, "Studio")
        let bots = try await client.bots()
        XCTAssertTrue(bots.map(\.id).contains("alpha"))
    }

    func testRemovingActiveHostSwitchesToRemainingThenUnpairedWhenLast() async throws {
        let client = FakeEngineClient(scenario: .multiHost)
        let settings = SettingsModel(client: client, app: .moss, version: "1.0 (1)")
        await settings.load()

        // Remove active host Studio -> switches to Workstation.
        let active = try XCTUnwrap(settings.hosts.first(where: \.isActive))
        XCTAssertEqual(active.name, "Studio")
        settings.requestRemoveHost(active)
        let firstRemoval = await settings.confirmRemoveHost()
        XCTAssertEqual(firstRemoval?.switched, true)
        XCTAssertEqual(firstRemoval?.nextActive?.name, "Workstation")
        XCTAssertEqual(settings.hosts.map(\.name), ["Workstation"])
        XCTAssertEqual(settings.hosts.map(\.isActive), [true])
        XCTAssertEqual(settings.computer?.name, "Workstation")
        XCTAssertEqual(settings.environments.map(\.computer), ["Workstation"])

        // Remove the last remaining host Workstation -> unpaired (nil).
        let last = try XCTUnwrap(settings.hosts.first)
        settings.requestRemoveHost(last)
        let finalRemoval = await settings.confirmRemoveHost()
        XCTAssertEqual(finalRemoval?.switched, true)
        XCTAssertNil(finalRemoval?.nextActive)
        XCTAssertTrue(settings.hosts.isEmpty)
        XCTAssertNil(settings.computer)
        XCTAssertTrue(settings.environments.isEmpty)
    }

    /// One pairing brought every environment, so the phone leaves them all: asked on the environment's own card, or by the phone when none answers.
    func testAPhoneWithAllEnvironmentsByOnePairingLeavesThemTogether() async throws {
        let client = FakeEngineClient(scenario: .joinedHosts)
        let settings = SettingsModel(client: client, app: .moss, version: "1.0 (1)")
        await settings.load()
        XCTAssertEqual(settings.hosts.map(\.name), ["Studio", "Workstation"])
        XCTAssertEqual(settings.hosts.map(\.joined), [true, true])
        XCTAssertTrue(settings.leavesAll)
        await settings.leave()
        XCTAssertFalse(settings.confirmingUnpair)
        XCTAssertNotNil(settings.host.raisedCard)
        let asked = await client.hostCalls.map(\.0)
        XCTAssertEqual(asked.last, "device.leave")
        // Nothing answers: the phone asks, and forgets both.
        await client.setHostConnection(id: "default", .unreachable(since: nil))
        await settings.load()
        await settings.leave()
        XCTAssertTrue(settings.confirmingUnpair)
        await settings.unpair()
        XCTAssertTrue(settings.hosts.isEmpty)
        XCTAssertNil(settings.computer)
        // Paired one by one, each is still forgotten by itself.
        let single = SettingsModel(client: FakeEngineClient(scenario: .multiHost), app: .moss, version: "1.0 (1)")
        await single.load()
        XCTAssertFalse(single.leavesAll)
    }

    func testUnreachableHostShowsItsOwnStateWithoutAffectingTheOther() async {
        let client = FakeEngineClient(scenario: .multiHost)
        let downSince = SampleData.now - 3_600_000
        await client.setHostConnection(id: SampleData.secondHostID, .unreachable(since: downSince))

        // Studio is still reachable and loads normally.
        let studioBots = BotsListModel(client: client, store: MemoryPinStore())
        await studioBots.load()
        XCTAssertEqual(studioBots.connection, .connected)
        XCTAssertFalse(studioBots.loadFailed)
        XCTAssertFalse(studioBots.rows.isEmpty)

        // Switching to Workstation shows Workstation's unreachable state.
        let settings = SettingsModel(client: client, app: .moss, version: "1.0 (1)")
        await settings.load()
        _ = await settings.switchHost(id: SampleData.secondHostID)
        XCTAssertEqual(settings.connection, .unreachable(since: downSince))

        let wsBots = BotsListModel(client: client, store: MemoryPinStore())
        await wsBots.load()
        XCTAssertEqual(wsBots.connection, .unreachable(since: downSince))
        XCTAssertTrue(wsBots.loadFailed)

        // Switching back to Studio restores connected state unaffected.
        _ = await settings.switchHost(id: "default")
        XCTAssertEqual(settings.connection, .connected)
        let studioBotsAgain = BotsListModel(client: client, store: MemoryPinStore())
        await studioBotsAgain.load()
        XCTAssertEqual(studioBotsAgain.connection, .connected)
        XCTAssertFalse(studioBotsAgain.loadFailed)
    }

    func testPairingCodeNeverLeaksInErrorsOrState() async {
        let client = FakeEngineClient(scenario: .multiHost)
        let settings = SettingsModel(client: client, app: .moss, version: "1.0 (1)")
        await settings.load()

        let secretToken = "top-secret-pairing-token-987654321"
        let pairing = settings.pairingModelForAddHost()
        await pairing.scanned("not-valid:\(secretToken)")
        let dump = String(describing: pairing.step)
        XCTAssertFalse(dump.contains(secretToken), "pairing link/token must never appear in state or error descriptions")
        if case .failed(let err) = pairing.step {
            XCTAssertFalse(err.message.contains(secretToken))
        } else {
            XCTFail("Expected failed step for invalid code")
        }
    }
}
