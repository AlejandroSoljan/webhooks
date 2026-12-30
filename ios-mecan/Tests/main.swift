import Foundation

let id = "0123456789abcdef01234567"
let signature = "Signature-for-simulator_123"
for host in ["asistobot.com.ar", "asisto.com.ar"] {
    let printed = URL(string: "https://\(host)/customer-app/MCN?claim=\(id)#code=\(signature)")!
    let opened = MecanTicketLink.destination(for: printed)
    precondition(opened?.absoluteString == "https://asisto.com.ar/customer-app/MCN?claim=\(id)&view=ticket#code=\(signature)")
    let kiosk = URL(string: "https://\(host)/customer-app/MCN?view=turns&presence=payload.sig")!
    precondition(MecanTicketLink.destination(for: kiosk)?.absoluteString == "https://asisto.com.ar/customer-app/MCN?presence=payload.sig&view=turns")
}
for invalid in [
    "https://example.com/customer-app/MCN?claim=\(id)#code=sig",
    "http://asistobot.com.ar/customer-app/MCN?claim=\(id)#code=sig",
    "https://asistobot.com.ar/customer-app/OTHER?claim=\(id)#code=sig",
    "https://asistobot.com.ar/customer-app/MCN?claim=\(id)",
    "https://asistobot.com.ar/customer-app/MCN?claim=\(id)&claim=\(id)#code=sig",
    "https://asistobot.com.ar/customer-app/MCN?claim=\(id)#code=sig&code=other",
    "https://asistobot.com.ar/customer-app/MCN?claim=invalid#code=sig"
] {
    precondition(MecanTicketLink.destination(for: URL(string: invalid)!) == nil)
}
print("Ticket and presence QR routing passed")
let receipt = String(repeating: "n", count: 43)
let ticket = NoticeLink.destination("https://asistobot.com.ar/customer-app/MCN?view=ticket&asisto_notice=" + receipt)
precondition(ticket.absoluteString == "https://asisto.com.ar/customer-app/MCN?view=ticket&asisto_notice=" + receipt)
precondition(NoticeLink.destination("https://asisto.com.ar/qr/MCN").absoluteString.hasSuffix("MCN?view=prices"))
precondition(NoticeLink.trusted(URL(string: "https://asistobot.com.ar/customer-app/MCN/account")))
precondition(NoticeLink.validInstallID("12345678-abc_def.00"))
precondition(!NoticeLink.validInstallID("12345678');alert(0)"))
for raw in ["http://asisto.com.ar/customer-app/MCN", "https://asisto.com.ar.ejemplo.test/customer-app/MCN",
            "https://asisto.com.ar/customer-app/OTRO", "https://asisto.com.ar@evil.test/customer-app/MCN",
            "https://asisto.com.ar:8000/customer-app/MCN"] {
    precondition(!NoticeLink.trusted(URL(string: raw)))
    precondition(NoticeLink.destination(raw + "?view=ticket") == MecanTicketLink.home)
}
precondition(NoticeLink.destination("https://asisto.com.ar/customer-app/MCN?claim=bad&asisto_notice=x") == MecanTicketLink.home)
print("Notification routing and tenant isolation passed")
