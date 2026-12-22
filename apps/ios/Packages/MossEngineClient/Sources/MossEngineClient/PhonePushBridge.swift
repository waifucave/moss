/// The platform stores registration material. No push key goes into the host index.
public protocol PhonePushBridge: Sendable {
    func register(_ link: ConnectionLink, host: String) async
    func presence(_ link: ConnectionLink, front: Bool, off: Bool) async
    func remove(host: String, last: Bool) async
}
