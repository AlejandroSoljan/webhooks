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

let clipURL = "https://appclip.apple.com/id?p=ar.com.asisto.mecan.Clip&ticket=\(id)&code=" + String(repeating: "a", count: 43)
let clip = ClipInvocation(URL(string: clipURL)!)
precondition(clip?.ticket == id && clip?.code.count == 43)
for bad in [clipURL + "&ticket=" + id, String(clipURL.dropLast()),
            clipURL.replacingOccurrences(of: "apple.com", with: "example.com"),
            clipURL.replacingOccurrences(of: "mecan.Clip", with: "scanner.Clip")] {
    precondition(ClipInvocation(URL(string: bad)!) == nil)
}
print("App Clip invocation routing passed")
