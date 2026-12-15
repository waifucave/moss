// A channel between a plugin's component and its own host half (`openChannel` in the component, `acceptChannels` in the
// host half): ordered, lossless messages of any size, each a JSON value and optional bytes, with request and reply and
// timeouts, built on the plugin API's byte streams. `ui.send` is for small, latest-wins notices; this is for a
// conversation. The plugin SDK's host entry and its `/ui` entry both export it.
export { CHANNEL_EARLY_MAX_BYTES, CHANNEL_MESSAGE_MAX_BYTES, CHANNEL_OPEN_TIMEOUT_MS, CHANNEL_REQUEST_TIMEOUT_MS, ChannelError } from "./channel";
export type { Channel, ChannelErrorCode, ChannelHandler, ChannelMessage, ChannelReply, RequestOptions } from "./channel";
export { acceptChannels, openChannel } from "./open";
export type { AcceptChannelsOptions, ChannelAcceptHandle, ChannelApi, OpenChannelOptions } from "./open";
