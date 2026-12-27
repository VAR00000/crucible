/** What git, gh, az and Node say when a service did not answer at all: no name, no route, a proxy or TLS failure, or a server error. */
const unreachable=/ProxyError|Proxy Authentication Required|Max retries exceeded|Failed to establish a new connection|Failed to connect to|Could(?:n't| not) connect to server|from proxy after CONNECT|CONNECT tunnel failed|RemoteDisconnected|Could not resolve(?! to )|no such host|name resolution|getaddrinfo|ENOTFOUND|EAI_AGAIN|ECONN(?:REFUSED|RESET|ABORTED)|ENETUNREACH|EHOSTUNREACH|connection (?:was |has been )?(?:refused|reset|aborted)|actively refused|forcibly closed|no route to host|ETIMEDOUT|time(?:d )?-?out|deadline exceeded|error connecting|unexpected EOF|: EOF\b|x509|SSLError|CERTIFICATE_VERIFY_FAILED|certificate (?:verify|has expired|signed by)|\btls: |(?:network|service) is (?:unreachable|unavailable)|HTTP (?:Error )?5\d\d|returned error: (?:429|5\d\d)|\b50[234] (?:Bad Gateway|Service Unavailable|Gateway)|can't be reached/i;
/** Links, and names such as `acme/timeout`: a repository can be called like a failure. */
const addresses=/\b[a-z][a-z\d+.-]*:\/\/[^\s"'<>]*[^\s"'<>:.,;)]|[\w.-]+(?:\/[\w.-]+)+/gi;
/**
 * Whether a service could not be reached. Ask this before any question about the sign-in: without a connection `gh auth status`
 * calls a good token invalid, and `az` can ask for a new login.
 */
export const serviceUnreachable=(text:string):boolean=>unreachable.test(text.replace(addresses,'…'));
