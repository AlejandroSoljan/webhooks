import SwiftUI
import WebKit

@main
struct MecanApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    var body: some Scene {
        WindowGroup { MecanHome(push: delegate) }
    }
}

private struct MecanHome: View {
    @ObservedObject var push: AppDelegate
    @Environment(\.scenePhase) private var phase
    @State private var failed = false

    var body: some View {
        NavigationStack {
            MecanWebView(push: push, destination: push.landing.url) { failed = $0 }
                .id(push.landing.id)
                .onChange(of: push.landing.id) { failed = false }
                .onOpenURL(perform: openTicket)
                .onContinueUserActivity(NSUserActivityTypeBrowsingWeb) { activity in
                    if let url = activity.webpageURL { openTicket(url) }
                }
                .task(id: phase) {
                    if phase == .active { await push.checkPermission() }
                }
                .toolbar {
                    if !push.enabled {
                        Button(push.denied ? "Configurar avisos" : "Activar avisos") {
                            Task { await push.checkPermission(ask: true) }
                        }
                    }
                }
                .overlay {
                    if failed {
                        ContentUnavailableView {
                            Label("No pudimos abrir Mecan", systemImage: "wifi.exclamationmark")
                        } actions: {
                            Button("Reintentar") { push.landing = .init(url: push.landing.url) }
                        }
                        .background(.background)
                    }
                }
        }
    }

    private func openTicket(_ url: URL) {
        guard let target = MecanTicketLink.destination(for: url) else { return }
        push.landing = .init(url: target)
    }
}

private struct MecanWebView: UIViewRepresentable {
    @ObservedObject var push: AppDelegate
    let destination: URL
    var loadFailed: (Bool) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(push: push, loadFailed: loadFailed) }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.allowsInlineMediaPlayback = true
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
        configuration.applicationNameForUserAgent = "MecanIOS/\(version)"
        let scripts = configuration.userContentController
        scripts.add(context.coordinator, name: "mecanInstallation")
        context.coordinator.bootstrap(scripts)
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.navigationDelegate = context.coordinator
        view.load(URLRequest(url: destination, timeoutInterval: 25))
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {
        context.coordinator.deliver(view)
    }

    @MainActor
    final class Coordinator: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
        private let push: AppDelegate
        private let loadFailed: (Bool) -> Void
        private var ready = false
        private var delivered: String?

        init(push: AppDelegate, loadFailed: @escaping (Bool) -> Void) {
            self.push = push
            self.loadFailed = loadFailed
        }

        func bootstrap(_ scripts: WKUserContentController) {
            guard let file = Bundle.main.url(forResource: "PushBridge", withExtension: "js"),
                  let source = try? String(contentsOf: file, encoding: .utf8),
                  NoticeLink.validInstallID(push.installID) else { return }
            let script = source + "('\(push.installID)', \(!push.confirmed));"
            scripts.removeAllUserScripts()
            scripts.addUserScript(WKUserScript(source: script, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        }

        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            guard !push.confirmed, message.name == "mecanInstallation", message.frameInfo.isMainFrame,
                  NoticeLink.trusted(message.frameInfo.request.url),
                  let id = message.body as? String, NoticeLink.validInstallID(id) else { return }
            push.confirm(id)
            bootstrap(controller)
        }

        func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
            ready = false
            delivered = nil
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            ready = true
            deliver(webView)
        }

        func deliver(_ view: WKWebView) {
            guard ready, NoticeLink.trusted(view.url), push.confirmed else { return }
            guard push.registeredToken != nil || push.denied else { return }
            let token = push.registeredToken ?? ""
            guard delivered != token else { return }
            delivered = token
            let call = """
            if (['https://asisto.com.ar','https://asistobot.com.ar'].includes(location.origin)
                && ['/customer-app/MCN','/customer-app/MCN/account','/qr/MCN'].includes(location.pathname)) {
              window.AsistoNative?.registered(id, token);
            }
            """
            view.callAsyncJavaScript(call, arguments: ["id": push.installID, "token": token],
                                     in: nil, in: .page, completionHandler: nil)
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { report(error) }
        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { report(error) }

        private func report(_ error: Error) {
            let failure = error as NSError
            guard failure.domain != NSURLErrorDomain || failure.code != NSURLErrorCancelled else { return }
            NSLog("Mecan web navigation failed: %@ %ld", failure.domain, failure.code)
            loadFailed(true)
        }
    }
}
