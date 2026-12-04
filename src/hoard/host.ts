// The part of NEO's plugin host the librarian's channels use. The plugin's main half passes
// its NeoMainHost; the server passes its ops registry, so the same channels answer
// `POST /v1/ops/<channel>` with no Electron in reach.
export type ChannelHost = Pick<NeoMainHost, 'handle' | 'log'> & { readonly paths: Pick<NeoMainHost['paths'], 'library'> };
