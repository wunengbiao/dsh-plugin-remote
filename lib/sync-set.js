// dsh-plugin-remote — which local plugins travel to the remote profile.
//
// The remote profile mirrors the DISABLED nothing: it gets the bundles the
// local profile actually enables, so a skill/command/tool that exists here also
// exists there. Our own package is excluded — it is copied as the plugin half,
// not installed from a registry.
import { readFileSync } from 'node:fs'
import path from 'node:path'

/** Package names that never travel (local-only or handled separately). */
export const ALWAYS_EXCLUDED = ['dsh-plugin-remote']

/**
 * Read the enabled bundle set of one local profile.
 *
 * @param {object} opts
 * @param {string} opts.dshHome - local harness home.
 * @param {string} [opts.profileName] - profile directory name (default 'web').
 * @param {string[]} [opts.exclude] - extra package names to skip.
 * @returns {Array<{name: string, spec: string}>}
 */
export function readEnabledPlugins({ dshHome, profileName = 'web', exclude = [] } = {}) {
  const file = path.join(dshHome, 'profiles', profileName, 'package.json')
  let pkg
  try {
    pkg = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return []
  }
  const deps = (pkg && pkg.dependencies) || {}
  const bundles = (pkg && pkg.dsh && pkg.dsh.profile && pkg.dsh.profile.bundles) || []
  const skip = new Set([...ALWAYS_EXCLUDED, ...(exclude || [])])
  const out = []
  for (const name of bundles) {
    const key = String(name)
    // Core bundles are already inside the pushed @deepseek-ai/dsh dependency.
    if (key.startsWith('@deepseek-ai/')) continue
    if (skip.has(key)) continue
    if (!deps[key]) continue
    out.push({ name: key, spec: String(deps[key]) })
  }
  return out
}
