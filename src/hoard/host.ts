// The part of NEO's plugin host the librarian's channels use. The plugin's main half passes
// its NeoMainHost; the server passes its ops registry, so the same channels answer
// `POST /v1/ops/<channel>` with no Electron in reach.
export type ChannelHost = Pick<NeoMainHost, 'handle' | 'log'> & {
  // `serves`: what of the library's paths the server's --folders serves; absent, all of it
  readonly paths: Pick<NeoMainHost['paths'], 'library'> & { readonly serves?: (path: string) => boolean };
};
