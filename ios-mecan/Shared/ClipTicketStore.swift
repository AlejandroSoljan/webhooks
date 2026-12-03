import Foundation
import Security

enum ClipTicketStore {
    private static let query: [String: Any] = [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: "ar.com.asisto.mecan.clip.ticket.v1"
    ]

    static func save(_ receipt: InstallTicket) throws {
        let key = query.merging([kSecAttrAccount as String: receipt.ticket]) { _, new in new }
        let data = try JSONEncoder().encode(receipt)
        let status = SecItemAdd(key.merging([
            kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly
        ]) { _, new in new } as CFDictionary, nil)
        let result = status == errSecDuplicateItem
            ? SecItemUpdate(key as CFDictionary, [kSecValueData as String: data] as CFDictionary)
            : status
        if result != errSecSuccess { throw NSError(domain: NSOSStatusErrorDomain, code: Int(result)) }
    }

    static func pending() -> [InstallTicket] {
        let search = query.merging([
            kSecReturnPersistentRef as String: true,
            kSecMatchLimit as String: kSecMatchLimitAll
        ]) { _, new in new }
        var items: CFTypeRef?
        guard SecItemCopyMatching(search as CFDictionary, &items) == errSecSuccess else { return [] }
        return (items as? [Data] ?? []).compactMap { reference -> InstallTicket? in
            let lookup: [String: Any] = [kSecValuePersistentRef as String: reference, kSecReturnData as String: true]
            var item: CFTypeRef?
            guard SecItemCopyMatching(lookup as CFDictionary, &item) == errSecSuccess,
                  let data = item as? Data,
                  let receipt = try? JSONDecoder().decode(InstallTicket.self, from: data) else { return nil }
            if Date().timeIntervalSince(receipt.saved) > 86400 {
                remove(receipt.ticket)
                return nil
            }
            return receipt
        }.sorted { $0.saved < $1.saved }
    }

    static func remove(_ ticket: String) {
        let key = query.merging([kSecAttrAccount as String: ticket]) { _, new in new }
        SecItemDelete(key as CFDictionary)
    }
}
