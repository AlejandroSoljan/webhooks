import Foundation

struct ClipInvocation: Equatable {
    let ticket: String
    let code: String

    init?(_ url: URL) {
        guard let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              parts.scheme == "https", parts.host == "appclip.apple.com",
              parts.port == nil, parts.user == nil, parts.password == nil,
              parts.percentEncodedPath == "/id" else { return nil }
        let query = parts.queryItems ?? []
        func value(_ key: String) -> String? {
            let matches = query.filter { $0.name == key }
            return matches.count == 1 ? matches[0].value : nil
        }
        guard value("p") == "ar.com.asisto.mecan.Clip",
              let ticket = value("ticket"), ticket.utf8.count == 24,
              ticket.range(of: "^[a-f0-9]{24}$", options: .regularExpression) != nil,
              let code = value("code"), code.utf8.count == 43,
              code.range(of: "^[A-Za-z0-9_-]{43}$", options: .regularExpression) != nil else { return nil }
        self.ticket = ticket
        self.code = code
    }
}

struct InstallTicket: Codable {
    let ticket: String
    let owner: String
    let saved: Date
}
