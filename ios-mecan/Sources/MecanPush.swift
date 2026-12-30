import FirebaseCore
import FirebaseMessaging
import SwiftUI
import UserNotifications

@MainActor
final class AppDelegate: NSObject, UIApplicationDelegate, ObservableObject, MessagingDelegate, UNUserNotificationCenterDelegate {
    struct Landing {
        let id = UUID()
        let url: URL
    }
    @Published var landing = Landing(url: MecanTicketLink.home)
    @Published var enabled = false
    @Published var denied = false
    @Published private(set) var registeredToken: String?
    private static let installationKey = "mecan.installation"
    private(set) var installID = UserDefaults.standard.string(forKey: installationKey) ?? UUID().uuidString
    private(set) var confirmed = UserDefaults.standard.string(forKey: installationKey) != nil
    private var apnsReady = false
    private var pending: String?
    private var sending = false
    private var retry: Task<Void, Never>?
    private var failures = 0

    func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        FirebaseApp.configure()
        UNUserNotificationCenter.current().delegate = self
        Messaging.messaging().delegate = self
        return true
    }

    func confirm(_ value: String) {
        guard !confirmed, NoticeLink.validInstallID(value) else { return }
        installID = value
        confirmed = true
        UserDefaults.standard.set(value, forKey: Self.installationKey)
        sendIfReady()
    }

    func checkPermission(ask: Bool = false) async {
        let center = UNUserNotificationCenter.current()
        if ask {
            if await center.notificationSettings().authorizationStatus == .denied {
                if let url = URL(string: UIApplication.openSettingsURLString) { await UIApplication.shared.open(url) }
                return
            }
            _ = try? await center.requestAuthorization(options: [.alert, .sound, .badge])
        }
        let status = await center.notificationSettings().authorizationStatus
        denied = status == .denied
        enabled = [.authorized, .provisional, .ephemeral].contains(status)
        guard enabled else {
            retry?.cancel()
            pending = nil
            apnsReady = false
            registeredToken = nil
            if denied && UserDefaults.standard.bool(forKey: "mecan.hadPush") {
                UIApplication.shared.unregisterForRemoteNotifications()
                do {
                    try await Messaging.messaging().deleteToken()
                    UserDefaults.standard.removeObject(forKey: "mecan.hadPush")
                } catch { /* Retry on next activation. */ }
            }
            return
        }
        UIApplication.shared.registerForRemoteNotifications()
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        guard enabled else { return }
        Messaging.messaging().apnsToken = deviceToken
        apnsReady = true
        refresh()
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        scheduleRetry()
    }

    nonisolated func messaging(_ messaging: Messaging, didReceiveRegistrationToken fcmToken: String?) {
        Task { @MainActor [weak self] in
            guard let self, self.enabled, self.apnsReady else { return }
            self.refresh()
        }
    }

    private var refreshing = false
    private var refreshAgain = false
    private func refresh() {
        guard enabled && apnsReady else { return }
        if refreshing { refreshAgain = true; return }
        refreshing = true
        Task {
            defer {
                refreshing = false
                if refreshAgain { refreshAgain = false; refresh() }
            }
            guard let token = try? await Messaging.messaging().token(), !token.isEmpty else {
                scheduleRetry()
                return
            }
            guard enabled && apnsReady else { return }
            if pending == token || registeredToken == token { return }
            pending = token
            sendIfReady()
        }
    }

    private func scheduleRetry() {
        guard enabled else { return }
        retry?.cancel()
        let seconds = min(300, 5 << min(failures, 6))
        failures += 1
        retry = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(seconds)) } catch { return }
            guard let self, self.enabled else { return }
            if !self.apnsReady { UIApplication.shared.registerForRemoteNotifications() }
            else if self.pending != nil { self.sendIfReady() }
            else { self.refresh() }
        }
    }

    private func sendIfReady() {
        guard enabled, confirmed, !sending, let token = pending else { return }
        sending = true
        let request = Self.deviceRequest(id: installID, token: token)
        Task {
            defer {
                sending = false
                if pending != token { sendIfReady() }
            }
            do {
                let (_, response) = try await URLSession.shared.data(for: request, delegate: NoRedirect())
                guard pending == token, enabled else { return }
                guard let http = response as? HTTPURLResponse, (200...299).contains(http.statusCode) else {
                    scheduleRetry()
                    return
                }
                pending = nil
                failures = 0
                retry?.cancel()
                UserDefaults.standard.set(true, forKey: "mecan.hadPush")
                registeredToken = token
            } catch { scheduleRetry() }
        }
    }

    static func deviceRequest(id: String, token: String) -> URLRequest {
        var request = URLRequest(url: URL(string: "https://asistobot.com.ar/api/customer-app/MCN/devices")!, timeoutInterval: 15)
        request.httpMethod = "POST"
        request.httpShouldHandleCookies = false
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
        request.setValue("MecanIOS/\(version) (iPhone)", forHTTPHeaderField: "User-Agent")
        request.httpBody = try? JSONEncoder().encode(["installId": id, "pushToken": token, "deviceName": "iPhone"])
        return request
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                            withCompletionHandler completion: @escaping (UNNotificationPresentationOptions) -> Void) {
        completion([.banner, .list, .sound])
    }

    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                            withCompletionHandler completion: @escaping () -> Void) {
        guard response.actionIdentifier == UNNotificationDefaultActionIdentifier else { completion(); return }
        let url = NoticeLink.destination(response.notification.request.content.userInfo["url"] as? String)
        Task { @MainActor in
            self.landing = Landing(url: url)
            completion()
        }
    }
}

private final class NoRedirect: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}
