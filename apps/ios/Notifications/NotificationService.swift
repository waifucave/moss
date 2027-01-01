import UserNotifications

final class NotificationService: UNNotificationServiceExtension {
    override func didReceive(_ request: UNNotificationRequest, withContentHandler handler: @escaping (UNNotificationContent) -> Void) {
        guard let (host, text) = AlertEnvelope.decode(request.content.userInfo),
              let content = request.content.mutableCopy() as? UNMutableNotificationContent else {
            handler(request.content)
            return
        }
        let language = AlertEnvelope.language
        content.title = text.heading(in: language)
        content.body = text.words(in: language)
        UNUserNotificationCenter.current().getDeliveredNotifications { all in
            UNUserNotificationCenter.current().removeDeliveredNotifications(withIdentifiers: AlertEnvelope.earlier(AlertEnvelope.shown(all), host: host, than: text))
            handler(content)
        }
    }
}
