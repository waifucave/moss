/// The platform stores registration material. No push key goes into the host index.
public protocol PhonePushBridge: Sendable {
    func register(_ link: ConnectionLink, host: String) async
    /// The engine's answer says what waits: the app's number and its notifications follow it.
    func presence(_ link: ConnectionLink, host: String, front: Bool, off: Bool) async
    func remove(host: String, last: Bool) async
}
