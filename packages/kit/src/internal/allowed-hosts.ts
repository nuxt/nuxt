type AllowedHosts = string[] | true

const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]', '::1'])

interface AllowedHostsOptions {
  devServer: { allowedHosts?: AllowedHosts }
  vite?: { server?: { allowedHosts?: AllowedHosts } }
}

/**
 * The hosts the dev server allows: `devServer.allowedHosts`, `vite.server.allowedHosts` and any
 * `extra` lists, deduplicated. `true` in any of them allows every host.
 *
 * Read on each call, so hosts added once the dev server is listening are included.
 *
 * @internal
 */
export function resolveAllowedHosts (options: AllowedHostsOptions, ...extra: Array<AllowedHosts | undefined>): AllowedHosts {
  const sources = [options.devServer.allowedHosts, options.vite?.server?.allowedHosts, ...extra]
  if (sources.includes(true)) {
    return true
  }
  const hosts = new Set<string>()
  for (const host of sources.flatMap(source => Array.isArray(source) ? source : [])) {
    if (typeof host === 'string' && host) {
      hosts.add(host)
    }
  }
  return [...hosts]
}

/**
 * The hosts a dev handler accepts: the loopback hosts and `hosts`, lowercased. `true` allows any host.
 *
 * @internal
 */
export function toDevAllowedHosts (hosts: AllowedHosts): ReadonlySet<string> | true {
  return hosts === true ? true : new Set([...LOOPBACK_HOSTS, ...hosts.map(host => host.toLowerCase())])
}

/**
 * Whether `host` is one of `allowedHosts`, compared in any case. An entry with a leading dot also
 * allows the domain itself and its subdomains.
 *
 * @internal
 */
export function isAllowedDevHost (host: string, allowedHosts: ReadonlySet<string>): boolean {
  const name = host.toLowerCase()
  for (const allowed of allowedHosts) {
    const entry = allowed.toLowerCase()
    if (name === entry || (entry.startsWith('.') && (name === entry.slice(1) || name.endsWith(entry)))) {
      return true
    }
  }
  return false
}
