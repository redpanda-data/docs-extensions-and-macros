'use strict'

// The plugin constants live here, free of the generator's side effects (it
// registers Handlebars helpers on load), so the rpkval: macro can read them
// inside an Antora build. generate-rpk-docs.js re-exports both.

/**
 * Known rpk plugins that are managed separately from rpk core (they have
 * install/uninstall/upgrade shim commands, and their real command tree only
 * appears when the plugin binary is installed in the generation environment).
 * Shared with rpk-docs-handler.js, which iterates this list to install each
 * plugin before running --print-tree.
 */
const KNOWN_PLUGINS = ['ai', 'check', 'connect', 'k8s', 'oxla']

/**
 * Subcommands that rpk core ships as a built-in shim for managed plugins,
 * present even when the plugin binary itself is not installed.
 */
const PLUGIN_SHIM_COMMANDS = new Set(['install', 'uninstall', 'upgrade'])

/**
 * Whether a command path under a plugin is rpk's own code: the plugin root
 * (`rpk k8s`) and its install/uninstall/upgrade shim (`rpk k8s install`)
 * ship in rpk, not in the plugin binary, so they are introduced in an rpk
 * release, not a plugin release.
 * @param {string} cmdPath - e.g. 'rpk k8s install'
 * @returns {boolean}
 */
function isRpkOwnedPluginPath (cmdPath) {
  const parts = String(cmdPath || '').split(' ')
  if (parts[0] !== 'rpk' || !KNOWN_PLUGINS.includes(parts[1])) return false
  return parts.length === 2 || (parts.length === 3 && PLUGIN_SHIM_COMMANDS.has(parts[2]))
}

module.exports = { KNOWN_PLUGINS, PLUGIN_SHIM_COMMANDS, isRpkOwnedPluginPath }
