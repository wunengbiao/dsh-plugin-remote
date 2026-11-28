// Where dsh-plugin-remote keeps its own state, locally.
//
// Every path is derived from DSH_HOME (the harness home), so the plugin never
// invents a second data root and a user who moves DSH_HOME moves the plugin's
// state with it.
import path from 'node:path'
import { homedir } from 'node:os'

/** Harness home: respect DSH_HOME when set, otherwise ~/.dsh. */
export function dshBase() {
  const env = process.env.DSH_HOME
  if (env && String(env).trim()) return path.resolve(String(env).trim())
  return path.join(homedir(), '.dsh')
}

/** One root for everything this plugin writes locally. */
export const PLUGIN_DIR_NAME = 'dsh-plugin-remote'

/** @returns {object} every local path this plugin uses, resolved for this install. */
export function localPaths() {
  const root = path.join(dshBase(), PLUGIN_DIR_NAME)
  return {
    root,
    hostsFile: path.join(root, 'hosts.json'),
    knownHostsFile: path.join(root, 'known_hosts.json'),
    recentFile: path.join(root, 'recent.json'),
    opensshKnownHostsFile: path.join(root, 'known_hosts'),
    forwardsFile: path.join(root, 'forwards.json'),
    auditFile: path.join(root, 'audit.log'),
    logsDir: path.join(root, 'logs'),
    buildRoot: path.join(root, 'build'),
    cacheRoot: path.join(root, 'cache'),
    secretsDir: path.join(root, '.secrets'),
  }
}
