import Foundation

enum MecanTicketLink {
    static let home = URL(string: "https://asisto.com.ar/customer-app/MCN")!
    static let myTickets = URL(string: "https://asisto.com.ar/customer-app/MCN?view=ticket")!

    // Both the kiosk and paper receipts can reference the older domain.
    // Always claim on the app's origin so that WKWebView keeps its existing installation.
    static func destination(for url: URL) -> URL? {
        guard let incoming = URLComponents(url: url, resolvingAgainstBaseURL: false),
              incoming.scheme?.lowercased() == "https",
              let host = incoming.host?.lowercased(),
              ["asistobot.com.ar", "asisto.com.ar"].contains(host),
              incoming.user == nil, incoming.password == nil, incoming.port == nil,
              incoming.percentEncodedPath == home.path else { return nil }

        let query = incoming.queryItems ?? []
        func single(_ name: String, in items: [URLQueryItem]) -> String? {
            let matches = items.filter { $0.name == name }
            return matches.count == 1 ? matches[0].value : nil
        }
        var target = URLComponents(url: home, resolvingAgainstBaseURL: false)!
        if query.contains(where: { $0.name == "claim" }) {
            var fragment = URLComponents()
            fragment.percentEncodedQuery = incoming.percentEncodedFragment
            guard let id = single("claim", in: query),
                  id.range(of: "^[0-9a-fA-F]{24}$", options: .regularExpression) != nil, id.utf8.count == 24,
                  let code = single("code", in: fragment.queryItems ?? []),
                  !code.isEmpty, code.count <= 256,
                  code.range(of: "^[A-Za-z0-9_-]+$", options: .regularExpression) != nil else { return nil }
            target.queryItems = [URLQueryItem(name: "claim", value: id), URLQueryItem(name: "view", value: "ticket")]
            target.fragment = "code=" + code
        } else {
            guard let presence = single("presence", in: query), !presence.isEmpty, presence.count <= 500 else { return nil }
            target.queryItems = [URLQueryItem(name: "presence", value: presence), URLQueryItem(name: "view", value: "turns")]
        }
        return target.url
    }
}
