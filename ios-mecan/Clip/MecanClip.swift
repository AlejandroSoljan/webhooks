import SwiftUI
import StoreKit

private struct QueueTicket: Decodable {
    let id: String
    let displayNumber: String
    let sectorName: String
    let status: String
    let peopleAhead: Int?
}

@main
struct MecanClip: App {
    var body: some Scene { WindowGroup { TicketView() } }
}

private struct TicketView: View {
    @State private var invocation: ClipInvocation?
    @State private var ticket: QueueTicket?
    @State private var error: String?
    @State private var loading = false
    @State private var install = false
    @State private var generation = UUID()

    var body: some View {
        VStack(spacing: 18) {
            if let ticket {
                Text(ticket.sectorName).font(.title2.bold())
                Text(ticket.displayNumber).font(.system(size: 76, weight: .bold)).foregroundStyle(.red)
                if ticket.status == "CALLED" { Text("¡Es tu turno!") }
                else if let ahead = ticket.peopleAhead {
                    Text(ahead == 0 ? "Sos el próximo" : (ahead == 1 ? "1 persona antes" : "\(ahead) personas antes"))
                }
                Button("Actualizar") { load() }.disabled(loading)
                Button("Instalar Mecan desde el App Store") { install = true }
                    .buttonStyle(.borderedProminent).tint(.red)
            } else if loading { ProgressView("Buscando tu turno…") }
            if let error {
                Text(error).multilineTextAlignment(.center)
                if invocation != nil { Button("Reintentar") { load() }.disabled(loading) }
            } else if invocation == nil {
                Text("Escaneá el QR de tu turno en Mecan.")
            }
        }
        .padding()
        .appStoreOverlay(isPresented: $install) { SKOverlay.AppClipConfiguration(position: .bottom) }
        .onContinueUserActivity(NSUserActivityTypeBrowsingWeb) { activity in
            if let url = activity.webpageURL { open(url) }
        }
        .onOpenURL(perform: open)
    }

    private func open(_ url: URL) {
        generation = UUID()
        invocation = ClipInvocation(url)
        ticket = nil
        install = false
        error = nil
        loading = false
        if invocation != nil { load() }
    }

    private func load() {
        guard let invocation, !loading else { return }
        let current = generation
        let previous = ticket
        let defaults = UserDefaults.standard
        let owner = defaults.string(forKey: "installation") ?? UUID().uuidString
        defaults.set(owner, forKey: "installation")
        loading = true
        error = nil
        Task { @MainActor in
            defer { if generation == current { loading = false } }
            do {
                let base = URL(string: "https://asisto.com.ar/api/customer-app/MCN/tickets/")!.appendingPathComponent(invocation.ticket)
                var request: URLRequest
                if previous != nil {
                    request = URLRequest(url: base.appending(queryItems: [URLQueryItem(name: "installId", value: owner)]))
                } else {
                    request = URLRequest(url: base.appendingPathComponent("claim"))
                    request.httpMethod = "POST"
                    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
                    request.httpBody = try JSONEncoder().encode(["code": invocation.code, "installId": owner])
                }
                request.cachePolicy = .reloadIgnoringLocalCacheData
                let (data, response) = try await URLSession.shared.data(for: request)
                guard generation == current else { return }
                guard let http = response as? HTTPURLResponse, http.statusCode == 200 else {
                    let message = (try? JSONDecoder().decode([String: String].self, from: data))?["error"]
                    throw NSError(domain: "Mecan", code: 1, userInfo: [NSLocalizedDescriptionKey: message ?? "No pudimos consultar el turno."])
                }
                let result = try JSONDecoder().decode(QueueTicket.self, from: data)
                guard result.id == invocation.ticket, ["WAITING", "CALLED"].contains(result.status) else {
                    ticket = nil
                    throw NSError(domain: "Mecan", code: 2, userInfo: [NSLocalizedDescriptionKey: "El turno ya finalizó."])
                }
                try ClipTicketStore.save(InstallTicket(ticket: result.id, owner: owner, saved: Date()))
                ticket = result
                if previous == nil { install = true }
            } catch let problem {
                if generation == current { error = problem.localizedDescription }
            }
        }
    }
}
