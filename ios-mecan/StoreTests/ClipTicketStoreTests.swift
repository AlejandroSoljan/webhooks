import XCTest
@testable import Mecan

final class ClipTicketStoreTests: XCTestCase {
    func testReadsDistinctTicketsAndRemovesOnlyConsumedItem() throws {
        let first = UUID().uuidString
        let second = UUID().uuidString
        defer {
            ClipTicketStore.remove(first)
            ClipTicketStore.remove(second)
        }
        for key in [first, second] {
            try ClipTicketStore.save(InstallTicket(ticket: key, owner: "clip-installation", saved: Date()))
        }
        try ClipTicketStore.save(InstallTicket(ticket: first, owner: "same-installation", saved: Date()))
        var items = ClipTicketStore.pending()
        XCTAssertEqual(items.filter { $0.ticket == first }.map(\.owner), ["same-installation"])
        XCTAssertTrue(items.contains { $0.ticket == second })
        ClipTicketStore.remove(first)
        items = ClipTicketStore.pending()
        XCTAssertFalse(items.contains { $0.ticket == first })
        XCTAssertTrue(items.contains { $0.ticket == second })
    }
}
