type AllowedHosts = string[] | true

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
