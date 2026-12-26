/**
 * Client options for a Temporal server. gRPC sends every connection through the caller's proxy, also to this
 * machine, unless `no_proxy` names it, and a proxy cannot reach the server here (#1229).
 */
export function directAddress(address:string):{address:string;channelArgs?:{'grpc.enable_http_proxy':0}} {
  const host=address.replace(/:\d+$/,'').replace(/^\[|\]$/g,'').toLowerCase();
  return /^(?:localhost|127(?:\.\d+){3}|::1)$/.test(host)?{address,channelArgs:{'grpc.enable_http_proxy':0}}:{address};
}
