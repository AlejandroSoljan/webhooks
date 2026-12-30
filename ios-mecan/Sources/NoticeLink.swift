import Foundation

enum NoticeLink {
    static func validInstallID(_ raw: String) -> Bool {
        (8...120).contains(raw.utf8.count) && raw.utf8.allSatisfy {
            (48...57).contains($0) || (65...90).contains($0) || (97...122).contains($0) || [45,46,95].contains($0)
        }
    }

    static func trusted(_ url: URL?) -> Bool {
        guard let url, let c = URLComponents(url: url, resolvingAgainstBaseURL: false),
              c.scheme == "https", c.user == nil, c.password == nil, c.port == nil,
              ["asisto.com.ar", "asistobot.com.ar"].contains(c.host ?? "") else { return false }
        return ["/customer-app/MCN", "/customer-app/MCN/account", "/qr/MCN"].contains(c.percentEncodedPath)
    }

    // Treat a notification as a route, never as an arbitrary URL or QR claim.
    static func destination(_ raw: String?) -> URL {
        let home = MecanTicketLink.home
        guard let raw, let c = URLComponents(string: raw), c.scheme == "https",
              c.user == nil, c.password == nil, c.port == nil,
              ["asisto.com.ar", "asistobot.com.ar", "www.asisto.com.ar", "www.asistobot.com.ar"].contains(c.host ?? ""),
              [home.path, "/qr/MCN"].contains(c.percentEncodedPath) else { return home }
        var target = home
        let args = c.queryItems ?? []
        let view = c.percentEncodedPath == "/qr/MCN" ? "prices" : args.first { $0.name == "view" }?.value
        if let view, ["ticket", "turns", "prices", "offers", "home"].contains(view) {
            target.append(queryItems: [URLQueryItem(name: "view", value: view)])
        }
        let receipts = args.filter { $0.name == "asisto_notice" }
        if receipts.count == 1, let receipt = receipts.first?.value,
           receipt.utf8.count == 43, validInstallID(receipt), !receipt.contains(".") {
            target.append(queryItems: [URLQueryItem(name: "asisto_notice", value: receipt)])
        }
        return target
    }
}
