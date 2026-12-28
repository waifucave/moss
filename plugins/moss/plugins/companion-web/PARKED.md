# Web companion

Keep the companion at `not-yet` until the engine provides the host operations in
`host/api.ts` and takes over browser links.

The registry must serve `list()` from the environment’s current paired devices.
Return the id and kind of each device still paired. If the list is unavailable,
throw or reject. An empty list means the environment has no paired devices and
the companion will forget every stored browser.

Subscribe to registry changes before reading the list. Deliver changes during
startup too, so the companion can discard a stale answer and read again. It
waits for a successful read before opening listeners or offering pairing.
Removal closes local links and deletes the saved pair without waiting for the
handshake service to confirm removal.
