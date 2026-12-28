'use strict'

const { spawnSync } = require('child_process')
const path = require('path')
const fs = require('fs')
const os = require('os')
const semver = require('semver')
const { findRepoRoot } = require('../../cli-utils/doc-tools-utils')
const { generateRpkDocs, applyOverridesToTree, resolveReferences, shouldExcludeCommand, shouldUsePartialDir, derivePartialsDir, ROOT_ONLY_PLUGINS } = require('./generate-rpk-docs')
const { detectLinuxOnlyFromSource, warnIfDetectionLooksBroken } = require('./detect-platform-commands')
const { downloadRpkBinary, RPK_RELEASE_TAG_RE, RPK_CDN_BASE } = require('../../cli-utils/rpk-cdn')
const { generateRpkDiff, printDiffReport, generateWhatsNewSection, flattenToMap } = require('./report-delta')
const { loadAndValidateOverrides, ValidationResult } = require('./validate-overrides')
const { validateDirectory, formatResults } = require('./validate-output')
const { runOutputCheck, findHelpTextTypos } = require('./check-output')
const { isRpkOwnedPluginPath } = require('./known-plugins')
const { gitAuthEnv, redactCredentials } = require('../../cli-utils/git-credential-env')

/**
 * Known rpk plugins that are managed separately (have install/uninstall commands)
 */
const KNOWN_PLUGINS = ['ai', 'check', 'connect', 'k8s', 'oxla']

/**
 * Plugins whose docs can be refreshed individually with --plugin.
 * oxla is excluded: it is a "Coming Soon" stub with no installable binary.
 */
const REFRESHABLE_PLUGINS = ['ai', 'check', 'connect', 'k8s']

/**
 * Plugins whose docs only main owns. rpk ai renders to partials that a
 * separate plugin-release pipeline keeps current on main, and adp-docs
 * single-sources them from main. A full regeneration on a version branch
 * (beta, v/*) would re-render them from whatever plugin version installed
 * that day, so those runs leave the subtree untouched.
 */
const MAIN_ONLY_PLUGINS = ['ai']

/**
 * Resolve the docs branch a run's output is for: an explicit value, else
 * the pull request base branch on GitHub Actions (GITHUB_BASE_REF), else
 * the branch checked out in the repo. Null when none is known (for
 * example, a detached HEAD).
 * @param {string} repoRoot - Docs repo root
 * @param {string} [explicit] - Branch passed by the caller
 * @param {Object} [env] - Environment (defaults to process.env)
 * @returns {string|null}
 */
function resolveTargetBranch(repoRoot, explicit, env = process.env) {
  if (explicit) return explicit
  if (env.GITHUB_BASE_REF) return env.GITHUB_BASE_REF
  // symbolic-ref fails on a detached HEAD, which has no branch
  const head = spawnSync('git', ['symbolic-ref', '--short', '-q', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' })
  const branch = head.status === 0 ? head.stdout.trim() : ''
  return branch || null
}

/**
 * Main-only plugins to protect (leave untouched) for a run on this branch.
 * Only version branches protect them: beta, v/*, and v-WIP/*. main, an
 * unknown branch, and a run that refreshes the plugin itself (--plugin ai)
 * render them as before.
 * @param {string|null} branch - Target branch from resolveTargetBranch
 * @param {string} [refreshedPlugin] - Plugin this run refreshes, if any
 * @returns {string[]}
 */
function mainOnlyPluginsToProtect(branch, refreshedPlugin) {
  if (!branch || !(branch === 'beta' || /^v(-WIP)?\//.test(branch))) return []
  return MAIN_ONLY_PLUGINS.filter(pl => pl !== refreshedPlugin)
}

/**
 * Per-plugin install flags that pin a version (rpk <plugin> install <flag> <version>).
 * k8s uses the generic flag name; the others embed the plugin name.
 */
const PLUGIN_INSTALL_VERSION_FLAGS = {
  ai: '--ai-version',
  check: '--check-version',
  connect: '--connect-version',
  k8s: '--plugin-version'
}

/**
 * Manifest slugs at https://rpk-plugins.redpanda.com/<slug>/manifest.json
 * where the slug differs from the rpk command name.
 */
const PLUGIN_MANIFEST_SLUGS = { ai: 'rpai' }

const PLUGIN_MANIFEST_HOST = 'https://rpk-plugins.redpanda.com'

/**
 * Subcommands compiled into rpk itself for managed plugins. A plugin node
 * whose children are only these never actually installed.
 */
const PLUGIN_SHIM_SUBCOMMANDS = new Set(['install', 'uninstall', 'upgrade'])

/**
 * HOME inside the Docker build container. The golang images run as root.
 */
const CONTAINER_HOME = '/root'

/**
 * Parse Go version from 'go version' output
 * @param {string} versionOutput - Output from 'go version' command
 * @returns {string|null} Semver-compatible version string or null
 */
function parseGoVersion(versionOutput) {
  // go version go1.26.4 darwin/arm64 -> 1.26.4
  const match = versionOutput.match(/go(\d+\.\d+(?:\.\d+)?)/)
  return match ? match[1] : null
}

/**
 * Get required Go version from go.mod file
 * @param {string} sourcePath - Path to rpk source directory
 * @returns {string|null} Required Go version or null
 */
function getRequiredGoVersion(sourcePath) {
  const goModPath = path.join(sourcePath, 'go.mod')
  if (!fs.existsSync(goModPath)) {
    return null
  }
  const content = fs.readFileSync(goModPath, 'utf8')
  // go 1.26.4
  const match = content.match(/^go\s+(\d+\.\d+(?:\.\d+)?)/m)
  return match ? match[1] : null
}

/**
 * Check if installed Go version meets requirements
 * @param {string} installedVersion - Installed Go version
 * @param {string} requiredVersion - Required Go version from go.mod
 * @returns {boolean} True if version is sufficient
 */
function checkGoVersionSufficient(installedVersion, requiredVersion) {
  // Normalize to semver format (add .0 if needed)
  const normalize = (v) => {
    const parts = v.split('.')
    while (parts.length < 3) parts.push('0')
    return parts.join('.')
  }
  return semver.gte(normalize(installedVersion), normalize(requiredVersion))
}


/**
 * Extract all command paths from a command tree
 * @param {Object} tree - Command tree
 * @param {string} prefix - Command path prefix
 * @returns {Set<string>} Set of all command paths
 */
function extractCommandPaths(tree, prefix = '') {
  const paths = new Set()
  const fullPath = prefix ? `${prefix} ${tree.name}` : tree.name || 'rpk'
  paths.add(fullPath)

  if (tree.commands && Array.isArray(tree.commands)) {
    for (const cmd of tree.commands) {
      const childPaths = extractCommandPaths(cmd, fullPath)
      for (const p of childPaths) {
        paths.add(p)
      }
    }
  }
  return paths
}

/**
 * Detect Linux-only commands by comparing Linux and Darwin builds
 * @param {Object} linuxTree - Command tree from Linux build
 * @param {Object} darwinTree - Command tree from Darwin/macOS build
 * @returns {Set<string>} Commands that exist only on Linux
 */
function detectLinuxOnlyByComparison(linuxTree, darwinTree) {
  const linuxCommands = extractCommandPaths(linuxTree)
  const darwinCommands = extractCommandPaths(darwinTree)

  // Find commands in Linux but not in Darwin
  const linuxOnly = new Set()
  for (const cmd of linuxCommands) {
    if (!darwinCommands.has(cmd)) {
      linuxOnly.add(cmd)
    }
  }

  return linuxOnly
}

/**
 * Platform identifiers
 */
const PLATFORMS = {
  LINUX: 'linux',
  DARWIN: 'darwin',
  WINDOWS: 'windows'
}

/**
 * Get current platform identifier
 * @returns {string}
 */
function getCurrentPlatform() {
  const platform = os.platform()
  if (platform === 'darwin') return PLATFORMS.DARWIN
  if (platform === 'win32') return PLATFORMS.WINDOWS
  return PLATFORMS.LINUX
}

/**
 * Check if a command is a plugin by looking for install/uninstall subcommands
 * @param {Object} command - Command object from rpk tree
 * @returns {boolean}
 */
function isPlugin(command) {
  if (!command.commands || !Array.isArray(command.commands)) return false
  const subcommandNames = command.commands.map(c => c.name)
  return subcommandNames.includes('install') && subcommandNames.includes('uninstall')
}

/**
 * Detect all plugins in the rpk tree
 * @param {Object} tree - Full rpk command tree
 * @returns {string[]} Array of plugin names
 */
function detectPlugins(tree) {
  if (!tree.commands) return []
  return tree.commands
    .filter(cmd => isPlugin(cmd))
    .map(cmd => cmd.name)
}

/**
 * Prepare rpk source directory from a GitHub ref (branch or tag)
 * If sourcePath is provided and is a git repo, checkout the ref there
 * If no sourcePath, do a sparse checkout from GitHub to a temp directory
 * @param {string} sourceRef - Git ref (branch or tag, e.g., 'dev', 'v26.2.0')
 * @param {string} [sourcePath] - Optional local path to existing repo
 * @returns {string} Path to the rpk source directory (src/go/rpk)
 */
function prepareSourceFromRef(sourceRef, sourcePath = null) {
  if (sourcePath) {
    // Use existing local repo, checkout the specified ref
    const absolutePath = path.resolve(sourcePath)

    // Check if it's the rpk subdirectory or the repo root
    let repoRoot = absolutePath
    if (absolutePath.endsWith('src/go/rpk')) {
      repoRoot = absolutePath.replace(/\/src\/go\/rpk$/, '')
    } else if (fs.existsSync(path.join(absolutePath, 'src', 'go', 'rpk'))) {
      // It's the repo root
    } else {
      throw new Error(
        `Cannot determine repo root from ${absolutePath}\n` +
        `Provide either the repo root or src/go/rpk directory.`
      )
    }

    // Verify it's a git repo
    if (!fs.existsSync(path.join(repoRoot, '.git'))) {
      throw new Error(`Not a git repository: ${repoRoot}`)
    }

    console.log(`Checking out ref '${sourceRef}' in ${repoRoot}...`)

    // Fetch and checkout
    const fetchResult = spawnSync('git', ['fetch', 'origin', sourceRef], {
      cwd: repoRoot,
      encoding: 'utf8',
      timeout: 120000
    })

    if (fetchResult.status !== 0) {
      console.warn(`Warning: Could not fetch ref '${sourceRef}': ${fetchResult.stderr}`)
    }

    const checkoutResult = spawnSync('git', ['checkout', sourceRef], {
      cwd: repoRoot,
      encoding: 'utf8',
      timeout: 30000
    })

    if (checkoutResult.status !== 0) {
      throw new Error(`Failed to checkout ref '${sourceRef}': ${checkoutResult.stderr}`)
    }

    console.log(`Checked out ${sourceRef}`)
    return path.join(repoRoot, 'src', 'go', 'rpk')
  }

  // No local path - do sparse checkout from GitHub
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rpk-source-'))
  const repoDir = path.join(tmpDir, 'redpanda')

  // streaming-enterprise is private, so a token is required. gitAuthEnv
  // hands it to git through a credential helper carried in the subprocess
  // environment, so it never reaches argv, the remote URL, or the clone's
  // .git/config.
  const { getGitHubToken } = require('../../cli-utils/github-token')
  const token = getGitHubToken()
  if (!token) {
    throw new Error(
      'redpanda-data/streaming-enterprise is a private repository.\n' +
      'Set GH_TOKEN, GITHUB_TOKEN, or REDPANDA_GITHUB_TOKEN so the clone can authenticate.'
    )
  }
  const gitEnv = gitAuthEnv(token)

  console.log(`Sparse-cloning streaming-enterprise repo (ref: ${sourceRef}) to ${repoDir}...`)

  // Clone with sparse checkout
  const cloneResult = spawnSync('git', [
    'clone',
    '--depth', '1',
    '--filter=blob:none',
    '--sparse',
    '--branch', sourceRef,
    'https://github.com/redpanda-data/streaming-enterprise.git',
    repoDir
  ], {
    encoding: 'utf8',
    timeout: 120000,
    env: gitEnv,
    stdio: ['pipe', 'pipe', 'pipe']
  })

  if (cloneResult.status !== 0) {
    throw new Error(
      `Failed to clone streaming-enterprise repo with ref '${sourceRef}'.\n` +
      `Make sure the branch or tag exists.\n` +
      `Error: ${redactCredentials(cloneResult.stderr)}`
    )
  }

  // Set sparse checkout to only get rpk. With --filter=blob:none, the blobs
  // for src/go/rpk were not fetched by the clone above and are pulled lazily
  // here, so this invocation needs the same credential helper.
  const sparseResult = spawnSync('git', ['sparse-checkout', 'set', 'src/go/rpk'], {
    cwd: repoDir,
    encoding: 'utf8',
    timeout: 60000,
    env: gitEnv
  })

  if (sparseResult.status !== 0) {
    throw new Error(`Failed to set sparse checkout: ${redactCredentials(sparseResult.stderr)}`)
  }

  console.log(`Sparse checkout complete`)
  return path.join(repoDir, 'src', 'go', 'rpk')
}

/**
 * Check that Go is installed and can build sourcePath, logging the version.
 *
 * Two steps, so a network failure is never reported as "Go is not
 * installed":
 * 1. `go version` with no cwd: local only. If it fails, Go is not on PATH.
 * 2. Only when that version is older than go.mod requires: `go version` with
 *    cwd: sourcePath. Go's toolchain resolution (GOTOOLCHAIN=auto, the
 *    default since Go 1.21) reads go.mod there and can download a newer
 *    toolchain, the same way the later `go run` does. If that fails too, the
 *    error is the version mismatch, with the download failure appended.
 *
 * @param {string} sourcePath - Path to rpk Go source directory (src/go/rpk).
 * @param {Function} [log=console.log] - Progress logger.
 */
function ensureGoAvailable (sourcePath, log = console.log) {
  const bareGoCheck = spawnSync('go', ['version'], { encoding: 'utf8', timeout: 5000 })
  if (!bareGoCheck || bareGoCheck.status !== 0) {
    throw new Error(
      'Go is required for --from-source but was not found.\n' +
      'Install Go from https://go.dev/ and ensure it\'s in your PATH.'
    )
  }

  const installedGoVersion = parseGoVersion(bareGoCheck.stdout)
  const requiredGoVersion = getRequiredGoVersion(sourcePath)
  if (!installedGoVersion || !requiredGoVersion || checkGoVersionSufficient(installedGoVersion, requiredGoVersion)) {
    log(`Go version: ${bareGoCheck.stdout.trim()}`)
    return
  }

  const toolchainCheck = spawnSync('go', ['version'], { cwd: sourcePath, encoding: 'utf8', timeout: 120000 })
  const resolvedVersion = toolchainCheck && toolchainCheck.status === 0 ? parseGoVersion(toolchainCheck.stdout) : null
  if (resolvedVersion && checkGoVersionSufficient(resolvedVersion, requiredGoVersion)) {
    log(`Go version: ${toolchainCheck.stdout.trim()} (toolchain selected from go.mod; installed ${installedGoVersion})`)
    return
  }

  const toolchainNote = toolchainCheck && toolchainCheck.status !== 0
    ? ` Go's toolchain download also failed (it needs network access to proxy.golang.org): ${(toolchainCheck.stderr || '').trim().split('\n')[0]}`
    : ''
  throw new Error(
    `Go version mismatch: installed ${installedGoVersion}, required >= ${requiredGoVersion}\n` +
    `The rpk source (go.mod) requires Go ${requiredGoVersion} or newer.${toolchainNote}\n` +
    'Update Go: brew upgrade go (macOS) or download from https://go.dev/dl/'
  )
}

// How long a `go run` of rpk or of the source-string locator may take. On a
// machine with an empty module cache, such as a CI runner, Go downloads every
// dependency before it compiles, which alone can take more than two minutes.
const GO_RUN_TIMEOUT_MS = 15 * 60 * 1000

// spawnSync reports a timeout as error.code ETIMEDOUT, with a null status.
const timedOut = (result) => Boolean(result.error && result.error.code === 'ETIMEDOUT')

// Go's module download progress is not part of an error.
const withoutDownloadLines = (stderr) => String(stderr || '').split('\n').filter((l) => !/^go: downloading /.test(l)).join('\n').trim()

/**
 * Fetch rpk tree by running from Go source code
 * Useful for pre-releases before Docker images are published
 * @param {string} sourcePath - Path to rpk Go source directory (e.g., ~/redpanda/src/go/rpk)
 * @param {Function} [log=console.log] - Progress logger. Callers that print
 *   JSON on stdout (doc-tools overrides audit) pass a stderr logger.
 * @returns {Object} Parsed JSON tree
 */
function fetchRpkTreeFromSource(sourcePath, log = console.log) {
  // Verify the source path exists
  if (!fs.existsSync(sourcePath)) {
    throw new Error(
      `rpk source directory not found: ${sourcePath}\n` +
      'To use --from-source, you need a local checkout of the streaming-enterprise repository (private).\n' +
      'Clone it with: git clone https://github.com/redpanda-data/streaming-enterprise.git\n' +
      'Then point to: <repo>/src/go/rpk'
    )
  }

  // Verify it looks like the right directory (should have cmd/rpk)
  const mainPath = path.join(sourcePath, 'cmd', 'rpk', 'main.go')
  if (!fs.existsSync(mainPath)) {
    throw new Error(
      `Invalid rpk source directory: ${sourcePath}\n` +
      `Expected to find cmd/rpk/main.go. Make sure you point to the src/go/rpk directory.`
    )
  }

  log(`Building and running rpk from source at ${sourcePath}...`)
  ensureGoAvailable(sourcePath, log)

  // Run rpk directly from source using go run
  const result = spawnSync('go', ['run', 'cmd/rpk/main.go', '--print-tree'], {
    cwd: sourcePath,
    encoding: 'utf8',
    timeout: GO_RUN_TIMEOUT_MS, // includes the module download and the build
    maxBuffer: 50 * 1024 * 1024
  })

  if (timedOut(result)) {
    throw new Error(
      `Building and running rpk from source did not finish within ${GO_RUN_TIMEOUT_MS / 60000} minutes, so it was stopped.\n` +
      'On a machine with an empty Go module cache most of that time is the dependency download. ' +
      'Run "go mod download" in the source directory first, or check the network.'
    )
  }
  if (result.error) {
    throw new Error(`Failed to build/run rpk from source: ${result.error.message}`)
  }
  if (result.status !== 0) {
    const stderr = withoutDownloadLines(result.stderr)
    if (stderr.includes('unknown flag')) {
      throw new Error(
        `rpk source does not support --print-tree flag.\n` +
        `This feature requires rpk source from after the --print-tree feature was added.\n` +
        'Update your source checkout: cd <repo> && git pull origin dev'
      )
    }
    if (stderr.includes('go.mod') || stderr.includes('module')) {
      throw new Error(
        `Go module error while building rpk: ${stderr}\n` +
        'Try running "go mod download" in the source directory first.'
      )
    }
    throw new Error(
      `Failed to build/run rpk from source: ${stderr}\n` +
      'Common fixes:\n' +
      '  1. Update Go to the latest version\n' +
      '  2. Run "go mod download" in the source directory\n' +
      '  3. Ensure the source is up to date: git pull origin dev'
    )
  }

  try {
    return JSON.parse(replaceHomeDir(result.stdout, os.homedir()))
  } catch (err) {
    throw new Error(
      `Failed to parse rpk tree JSON from source build: ${err.message}\n` +
      'The build succeeded but the output was not valid JSON.\n' +
      'This may indicate a version mismatch or corrupted source.'
    )
  }
}

/**
 * Statically locate the file:line of every rpk command description and flag
 * usage string in a src/go/rpk checkout, with the locate-strings analyzer in
 * tools/rpk-docs/scripts/locate-strings. The analyzer only parses the Go
 * source (it never builds or runs rpk), because --print-tree carries no
 * source location.
 *
 * Coverage is partial by design. Managed plugins (ai, connect, k8s, byoc)
 * have no text in src/go/rpk, and the analyzer leaves out anything it cannot
 * resolve exactly (a computed Long, a flag registered through a helper
 * method). A path missing from the result means "no source location", never
 * "command does not exist".
 *
 * @param {string} sourcePath - Path to rpk Go source directory (src/go/rpk).
 * @param {Function} [log=console.log] - Logger for the analyzer's summary line.
 * @returns {Object[]} One entry per resolved command: { path (for example
 *   "rpk topic create"), description?: {file, line}, flags?: [{flag, file,
 *   line}] }. Files are relative to sourcePath.
 */
function locateRpkSourceStrings (sourcePath, log = console.log) {
  const analyzerDir = path.join(__dirname, 'scripts', 'locate-strings')
  const result = spawnSync('go', ['run', '.', '--repo', path.resolve(sourcePath)], {
    cwd: analyzerDir,
    encoding: 'utf8',
    timeout: GO_RUN_TIMEOUT_MS,
    maxBuffer: 50 * 1024 * 1024
  })
  if (timedOut(result)) {
    throw new Error(`The rpk source-string locator did not finish within ${GO_RUN_TIMEOUT_MS / 60000} minutes, so it was stopped.`)
  }
  if (result.error) {
    throw new Error(`Failed to run the rpk source-string locator: ${result.error.message}`)
  }
  if (result.status !== 0) {
    throw new Error(`Failed to run the rpk source-string locator: ${(result.stderr || '').trim()}`)
  }
  if (result.stderr && result.stderr.trim()) log(`locate-strings: ${result.stderr.trim()}`)
  let entries
  try {
    entries = JSON.parse(result.stdout)
  } catch (err) {
    throw new Error(`Failed to parse locate-strings output: ${err.message}`)
  }
  // Go encodes an empty result as null.
  return entries || []
}

/**
 * Build rpk from Go source inside a Linux Docker container (optional optimization).
 * Builds rpk binary, installs plugins, then runs --print-tree for complete command coverage.
 * Falls back to native Go build if Docker is unavailable.
 * @param {string} sourcePath - Path to rpk Go source directory (e.g., ~/redpanda/src/go/rpk)
 * @returns {Object} { tree, failedPlugins, installedPlugins, pluginFlagSources } — the parsed JSON tree plus the
 *   names of managed plugins whose install failed this run. Callers pass
 *   failedPlugins to generateRpkDocs as protectedPlugins so those plugins'
 *   existing pages and nav entries are preserved instead of treated as stale.
 */
function fetchRpkTreeFromLinuxSource(sourcePath, pluginPins = {}) {
  // Resolve to absolute path
  const absoluteSourcePath = path.resolve(sourcePath)

  // Verify the source path exists
  if (!fs.existsSync(absoluteSourcePath)) {
    throw new Error(
      `rpk source directory not found: ${absoluteSourcePath}\n` +
      'Expected a checkout of the streaming-enterprise repository (private).\n' +
      'Clone it with: git clone https://github.com/redpanda-data/streaming-enterprise.git'
    )
  }

  // Verify it looks like the right directory (should have cmd/rpk)
  const mainPath = path.join(absoluteSourcePath, 'cmd', 'rpk', 'main.go')
  if (!fs.existsSync(mainPath)) {
    throw new Error(
      `Invalid rpk source directory: ${absoluteSourcePath}\n` +
      'Expected to find cmd/rpk/main.go.\n' +
      'Make sure you point to the src/go/rpk directory inside your redpanda checkout.'
    )
  }

  // Docker is optional - used when available for Linux plugin support
  const dockerCheck = spawnSync('docker', ['--version'], { encoding: 'utf8', timeout: 5000 })
  if (dockerCheck.status !== 0) {
    // Docker not available - this function shouldn't be called
    throw new Error(
      'Docker not available for Linux container build.\n' +
      'Use fetchRpkTreeFromSource() for native Go build instead.'
    )
  }

  console.log(`Building and running rpk from source in Linux container...`)
  console.log(`Source path: ${absoluteSourcePath}`)

  // Start a container with the Go image, mount source, build rpk, install plugins, then print-tree
  // Use a long-running container so we can run multiple commands
  // Pin the Go image to the exact version required by go.mod to prevent
  // "go.mod requires go >= X.Y.Z (running X.Y.Z-1)" build failures when
  // golang:1 resolves to a patch release behind the requirement.
  const requiredGoVersion = getRequiredGoVersion(absoluteSourcePath)
  const goImage = requiredGoVersion ? `golang:${requiredGoVersion}` : 'golang:1'

  console.log('Starting build container...')
  const createResult = spawnSync('docker', [
    'run', '-d', '--rm',
    '-v', `${absoluteSourcePath}:/rpk-source:ro`,
    '-w', '/rpk-source',
    goImage,
    'sh', '-c', 'sleep 600' // Keep container alive for 10 minutes
  ], {
    encoding: 'utf8',
    timeout: 60000
  })

  let activeResult = createResult
  let activeImage = goImage

  if (createResult.status !== 0) {
    const stderr = createResult.stderr || ''
    if (stderr.includes('Cannot connect to the Docker daemon')) {
      throw new Error(
        'Docker daemon is not running.\n' +
        'Start Docker Desktop or the Docker service and try again.'
      )
    }

    // If the pinned tag couldn't be pulled (not yet on Docker Hub for a new
    // patch release), retry with golang:1 before giving up.
    const isPullFailure = requiredGoVersion && (
      stderr.includes('manifest unknown') ||
      stderr.includes('pull access denied') ||
      stderr.includes('not found') ||
      stderr.includes('repository does not exist')
    )
    if (isPullFailure) {
      console.warn(`⚠ Could not pull ${goImage}: ${stderr.trim()}`)
      console.log('Retrying with golang:1...')
      activeImage = 'golang:1'
      activeResult = spawnSync('docker', [
        'run', '-d', '--rm',
        '-v', `${absoluteSourcePath}:/rpk-source:ro`,
        '-w', '/rpk-source',
        activeImage,
        'sh', '-c', 'sleep 600'
      ], {
        encoding: 'utf8',
        timeout: 60000
      })
    }

    if (activeResult.status !== 0) {
      throw new Error(
        `Failed to create build container: ${activeResult.stderr || stderr}\n` +
        'Make sure Docker is running and has sufficient resources.'
      )
    }
  }

  const containerId = activeResult.stdout.trim()
  console.log(`Build container started: ${containerId.substring(0, 12)}`)

  try {
    // Step 1: Build rpk binary
    console.log('Building rpk binary...')
    // Module downloads from proxy.golang.org fail transiently (stream
    // INTERNAL_ERROR), especially on a cold module cache. Retry: the second
    // attempt reuses whatever the first already downloaded.
    let buildResult
    let binaryExists = false
    for (let attempt = 1; attempt <= 4; attempt++) {
      buildResult = spawnSync('docker', [
        'exec', containerId,
        'go', 'build', '-o', '/tmp/rpk', './cmd/rpk'
      ], {
        encoding: 'utf8',
        timeout: 300000 // 5 minutes per attempt
      })

      if (buildResult.status === 0) {
        // Trust but verify: docker exec has been observed returning zero for
        // a build that produced nothing, and everything downstream execs
        // /tmp/rpk. Treat a phantom success as a failed attempt.
        const binCheck = spawnSync('docker', [
          'exec', containerId, 'test', '-x', '/tmp/rpk'
        ], { encoding: 'utf8', timeout: 15000 })
        if (binCheck.status === 0) {
          binaryExists = true
          break
        }
        if (attempt < 4) {
          console.warn(`  Build attempt ${attempt} reported success but produced no binary; retrying...`)
          continue
        }
      } else if (attempt < 4) {
        const firstError = (buildResult.stderr || buildResult.signal || 'unknown error')
          .toString().trim().split('\n').slice(-1)[0]
        console.warn(`  Build attempt ${attempt} failed (${firstError}); retrying...`)
      }
    }

    if (!binaryExists) {
      const stderr = buildResult.stderr || ''
      throw new Error(
        `Failed to build rpk in Linux container: ${stderr || 'build produced no binary'}\n` +
        'Common causes:\n' +
        '  1. Source code is out of date - run: git pull origin dev\n' +
        '  2. Go module issues - the container will download dependencies automatically\n' +
        '  3. Insufficient Docker resources - check Docker Desktop settings'
      )
    }
    console.log('  ✓ rpk binary built')

    // Step 2: Install plugins
    console.log('Installing plugins for complete command coverage...')
    const failedPlugins = []
    const installedPlugins = []
    // Pins that an install actually used. A pin rpk rejected (the install
    // then fell back to latest) or a pin for a plugin without a version flag
    // is left out, so recordPluginVersions looks up what really installed.
    const appliedPins = {}
    for (const plugin of KNOWN_PLUGINS) {
      // A pin installs a specific version instead of the manifest's latest.
      // This is how pre-GA plugins (no version promoted to latest) get into a
      // full regeneration at all — without a pin their install resolves
      // nothing and their commands are absent from the tree.
      const pin = pluginPins[plugin]
      const versionFlag = PLUGIN_INSTALL_VERSION_FLAGS[plugin]
      const runInstall = (pinned) => {
        const args = ['exec', containerId, '/tmp/rpk', plugin, 'install']
        if (pinned && pin && versionFlag) {
          args.push(versionFlag, pin)
        }
        return spawnSync('docker', args, { encoding: 'utf8', timeout: 120000 })
      }

      console.log(`  Installing plugin: ${plugin}${pin ? ` (pinned to ${pin})` : ''}...`)
      let pinApplied = Boolean(pin && versionFlag)
      let installResult = runInstall(true)
      if (installResult.status !== 0 && pin) {
        const output = `${installResult.stderr || ''}${installResult.stdout || ''}`
        if (output.includes('unknown flag') || output.includes('is not valid')) {
          console.warn(`    rpk rejected the version pin for ${plugin}; retrying without the pin (installs latest)`)
          pinApplied = false
          installResult = runInstall(false)
        }
      }

      if (installResult.status === 0) {
        console.log(`    ✓ ${plugin} installed`)
        installedPlugins.push(plugin)
        if (pinApplied) appliedPins[plugin] = pin
      } else {
        const stderr = installResult.stderr || ''
        const stdout = installResult.stdout || ''
        if (stderr.includes('already installed') || stdout.includes('already installed')) {
          console.log(`    ✓ ${plugin} already installed`)
          installedPlugins.push(plugin)
        } else if (stderr.includes('unknown command') || stderr.includes('Error: unknown command')) {
          console.log(`    - ${plugin} is not an installable plugin`)
        } else {
          // A failed install is non-fatal: generation continues, but this
          // plugin's commands will be absent from the tree. Expected for
          // beta-only plugins with no version pin — `rpk <plugin> install`
          // finds no `latest` release because the plugin publisher's
          // stableVersionRe only promotes pure X.Y.Z versions, so their
          // commands only appear at GA unless the run pins a version.
          // See redpanda-data/docs#1801.
          console.warn(`    ✗ Failed to install ${plugin}: ${stderr || stdout}`)
          failedPlugins.push(plugin)
        }
      }
    }

    // Step 3: Run --print-tree with all plugins installed
    console.log('Fetching rpk tree with plugins installed...')
    const result = spawnSync('docker', [
      'exec', containerId,
      '/tmp/rpk', '--print-tree'
    ], {
      encoding: 'utf8',
      timeout: 120000,
      maxBuffer: 50 * 1024 * 1024
    })

    if (result.status !== 0) {
      const stderr = result.stderr || ''
      if (stderr.includes('unknown flag')) {
        throw new Error(
          `rpk source does not support --print-tree flag.\n` +
          `This feature requires rpk source from after the --print-tree feature was added.\n` +
          'Update your source checkout: cd <repo> && git pull origin dev'
        )
      }
      throw new Error(
        `Failed to run rpk --print-tree in Linux container: ${stderr}\n` +
        'The build succeeded but --print-tree failed.\n' +
        'This may indicate a version or configuration issue.'
      )
    }

    let tree
    try {
      tree = JSON.parse(replaceHomeDir(result.stdout, CONTAINER_HOME))
    } catch (err) {
      throw new Error(
        `Failed to parse rpk tree JSON from Linux source build: ${err.message}\n` +
        'The build and --print-tree succeeded but the output was not valid JSON.\n' +
        'This may indicate a version mismatch or corrupted source.'
      )
    }

    // Step 4: Fill in flags for plugin subtrees. Their commands come from
    // --help-autocomplete, which carries no flag data, so without this every
    // plugin command page renders an empty flags section.
    console.log('Filling in plugin command flags...')
    const pluginFlagSources = {}
    for (const plugin of KNOWN_PLUGINS) {
      const node = (tree.commands || []).find(c => c.name === plugin)
      if (!node || !pluginNodeHasRealCommands(node)) continue
      const { source, enriched } = fillPluginFlags(node, (argPath) => {
        const helpResult = spawnSync('docker', [
          'exec', containerId, '/tmp/rpk', ...argPath, '--help'
        ], { encoding: 'utf8', timeout: 30000 })
        return helpResult.status === 0 ? replaceHomeDir(helpResult.stdout, CONTAINER_HOME) : null
      })
      pluginFlagSources[plugin] = source
      if (source === 'tree') {
        console.log(`  ${plugin}: flags from the command tree`)
      } else if (enriched > 0) {
        console.log(`  ${plugin}: extracted flags for ${enriched} command(s) from --help`)
      }
    }

    return { tree, failedPlugins, installedPlugins, pluginFlagSources, appliedPins }
  } finally {
    // Clean up container
    console.log('Cleaning up build container...')
    spawnSync('docker', ['stop', containerId], {
      encoding: 'utf8',
      timeout: 30000
    })
  }
}

/**
 * Add platform markers to command tree based on source analysis
 * @param {Object} tree - Command tree from rpk --print-tree
 * @param {Set<string>} linuxOnlyCommands - Set of Linux-only command paths
 * @returns {Object} Tree with platform availability info
 */
function addPlatformMarkersFromSource(tree, linuxOnlyCommands) {
  const isLinuxOnly = (cmdPath) => {
    // Check if this command or any parent is Linux-only from source detection
    // Detection comes from: 1) Go build tags in source, 2) dynamic comparison of Linux vs Darwin builds
    return linuxOnlyCommands.has(cmdPath) ||
           [...linuxOnlyCommands].some(loc => cmdPath.startsWith(loc + ' '))
  }

  // Collect every tree path actually marked Linux-only so the persisted
  // linux_only_commands list is fully expanded (each descendant listed),
  // matching what dynamic Linux-vs-Darwin tree comparison produces.
  const markedPaths = new Set()

  const markCommands = (commands, parentPath = 'rpk') => {
    if (!commands) return commands
    return commands.map(cmd => {
      const fullPath = `${parentPath} ${cmd.name}`
      const linuxOnly = isLinuxOnly(fullPath)
      if (linuxOnly) markedPaths.add(fullPath)
      const platforms = linuxOnly
        ? [PLATFORMS.LINUX]
        : [PLATFORMS.LINUX, PLATFORMS.DARWIN]
      return {
        ...cmd,
        platforms,
        commands: markCommands(cmd.commands, fullPath)
      }
    })
  }

  // Log detected Linux-only commands
  if (linuxOnlyCommands.size > 0) {
    console.log(`Detected ${linuxOnlyCommands.size} Linux-only command path(s) from source:`)
    for (const cmd of linuxOnlyCommands) {
      console.log(`  - ${cmd}`)
    }
  }

  const markedCommands = markCommands(tree.commands)

  return {
    ...tree,
    platforms: [PLATFORMS.LINUX, PLATFORMS.DARWIN],
    // Union of detected paths and marked tree paths: keeps detected roots
    // even when the tree was built on a platform where they don't exist
    linux_only_commands: [...new Set([...linuxOnlyCommands, ...markedPaths])].sort(),
    commands: markedCommands
  }
}

/**
 * Get platform availability description for a command
 * @param {string[]} platforms - Array of platform identifiers
 * @returns {string} Human-readable description
 */
function getPlatformDescription(platforms) {
  if (!platforms || platforms.length === 0) return ''
  if (platforms.length >= 2 && platforms.includes(PLATFORMS.LINUX) && platforms.includes(PLATFORMS.DARWIN)) {
    return '' // Available on all major platforms, no need to note
  }
  if (platforms.length === 1) {
    switch (platforms[0]) {
      case PLATFORMS.LINUX:
        return 'Linux only'
      case PLATFORMS.DARWIN:
        return 'macOS only'
      case PLATFORMS.WINDOWS:
        return 'Windows only'
      default:
        return platforms[0]
    }
  }
  return platforms.map(p => {
    switch (p) {
      case PLATFORMS.LINUX: return 'Linux'
      case PLATFORMS.DARWIN: return 'macOS'
      case PLATFORMS.WINDOWS: return 'Windows'
      default: return p
    }
  }).join(', ')
}

/**
 * Load overrides from JSON file with validation
 * @param {string} overridesPath - Path to overrides file
 * @param {Object} [commandTree] - Optional command tree for path validation
 * @param {Object} [options] - Options
 * @param {boolean} [options.strict=false] - If true, throw on validation errors
 * @returns {Object|null} Overrides object or null if not found
 */
function loadOverrides(overridesPath, commandTree = null, options = {}) {
  const { strict = false } = options

  if (!overridesPath || !fs.existsSync(overridesPath)) {
    return null
  }

  const { overrides, validation } = loadAndValidateOverrides(overridesPath, commandTree)

  // Report validation issues
  if (validation.errors.length > 0 || validation.warnings.length > 0) {
    console.log('\n' + '='.repeat(60))
    console.log('OVERRIDE VALIDATION RESULTS')
    console.log('='.repeat(60))
    console.log(validation.format())
    console.log('='.repeat(60) + '\n')
  }

  // In strict mode, fail on errors
  if (strict && !validation.valid) {
    throw new Error(
      `Override validation failed with ${validation.errors.length} error(s).\n` +
      `Fix the issues above or run without --strict to proceed with warnings.`
    )
  }

  // Warn but continue on non-strict validation failures
  if (!validation.valid && !strict) {
    console.warn(
      `⚠ Proceeding with ${validation.errors.length} validation error(s). ` +
      `Generated docs may be incorrect.`
    )
  }

  return { overrides, validation }
}

/**
 * Merge deprecation metadata for commands still present in the tree into the
 * overrides file, so their pages render deprecation banners without manual
 * curation. Hidden deprecated commands are excluded: they are absent from
 * --print-tree, have no pages, and would only produce unknown-path warnings.
 * Commands whose overrides already carry a `deprecated` value are left alone.
 * @param {Object} deprecatedCommands - Map from scan-deprecated-commands.js
 * @param {Object} tree - Current command tree
 * @param {string} overridesPath - Path to overrides JSON file
 */
function mergeVisibleDeprecationsIntoOverrides(deprecatedCommands, tree, overridesPath) {
  const entries = Object.entries(deprecatedCommands || {})
  if (entries.length === 0 || !overridesPath || !fs.existsSync(overridesPath)) {
    return
  }

  const treePaths = new Set(flattenToMap(tree).keys())

  let overrides
  try {
    overrides = JSON.parse(fs.readFileSync(overridesPath, 'utf8'))
  } catch (err) {
    console.warn(`Warning: Could not parse overrides file for deprecation merge: ${err.message}`)
    return
  }
  if (!overrides.commands) {
    overrides.commands = {}
  }

  let annotated = 0
  for (const [cmdPath, info] of entries) {
    if (!treePaths.has(cmdPath)) continue
    const existing = overrides.commands[cmdPath] || {}
    if (existing.deprecated !== undefined) continue
    overrides.commands[cmdPath] = {
      ...existing,
      deprecated: true,
      ...(info.deprecatedMessage && !existing.deprecatedMessage
        ? { deprecatedMessage: info.deprecatedMessage } : {}),
      ...(info.replacement && !existing.replacement
        ? { replacement: info.replacement } : {})
    }
    annotated++
  }

  if (annotated > 0) {
    fs.writeFileSync(overridesPath, JSON.stringify(overrides, null, 2), 'utf8')
    console.log(`Annotated ${annotated} visible deprecated command(s) in ${overridesPath}`)
  }
}

/**
 * Save versioned JSON tree
 * @param {Object} data - Data to save
 * @param {string} version - Version string
 * @param {string} dataDir - Output directory
 * @returns {string} Path to saved file
 */
function saveVersionedJson(data, version, dataDir) {
  const normalizedVersion = version.startsWith('v') ? version : `v${version}`
  const fileName = `rpk-${normalizedVersion}.json`
  const filePath = path.join(dataDir, fileName)

  fs.mkdirSync(dataDir, { recursive: true })
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8')

  console.log(`Saved versioned JSON to ${filePath}`)
  return filePath
}

/**
 * Load existing versioned JSON
 * @param {string} version - Version string
 * @param {string} dataDir - Data directory
 * @returns {Object|null} Loaded data or null
 */
function loadVersionedJson(version, dataDir) {
  const normalizedVersion = version.startsWith('v') ? version : `v${version}`
  const fileName = `rpk-${normalizedVersion}.json`
  const filePath = path.join(dataDir, fileName)

  if (!fs.existsSync(filePath)) {
    return null
  }

  try {
    const content = fs.readFileSync(filePath, 'utf8')
    return JSON.parse(content)
  } catch (err) {
    console.warn(`Warning: Could not load ${filePath}: ${err.message}`)
    return null
  }
}

/**
 * Update overrides file with introducedInVersion for new commands and flags
 * @param {Object} diffData - Diff data with new commands and flags
 * @param {string} overridesPath - Path to overrides JSON file
 * @param {string} version - Version to set as introducedInVersion
 * @param {Object} [pluginVersions] - Plugin versions keyed by rpk command
 *   name. Commands under a plugin subtree are stamped with the plugin's own
 *   version (the page note renders "introduced in <plugin> version X"), not
 *   the rpk version, because plugins release on their own cadence.
 */
function updateOverridesWithIntroducedVersions(diffData, overridesPath, version, pluginVersions = {}, options = {}) {
  const hasNewCommands = diffData.details.newCommands && diffData.details.newCommands.length > 0
  const hasNewFlags = diffData.details.newFlags && diffData.details.newFlags.length > 0

  if (!hasNewCommands && !hasNewFlags) {
    return
  }

  // "rpk connect lint" -> pluginVersions.connect, else the rpk version.
  // The plugin root and its install/uninstall/upgrade shim ship in rpk, so
  // they take the rpk version (isRpkOwnedPluginPath).
  const pluginOwned = (cmdPath) => !isRpkOwnedPluginPath(cmdPath) && KNOWN_PLUGINS.includes(cmdPath.split(' ')[1])
  const versionFor = (cmdPath) => {
    const topLevel = cmdPath.split(' ')[1]
    return (pluginOwned(cmdPath) && pluginVersions[topLevel]) || version
  }
  // A new flag on the plugin root is the plugin's when the plugin defines it
  const flagPluginOwned = (cmdPath, flag) => pluginOwned(cmdPath) ||
    (cmdPath.split(' ').length === 2 && KNOWN_PLUGINS.includes(cmdPath.split(' ')[1]) && flag.from_plugin === true)
  const flagVersionFor = (cmdPath, flag) => {
    const topLevel = cmdPath.split(' ')[1]
    return (flagPluginOwned(cmdPath, flag) && pluginVersions[topLevel]) || version
  }

  // Plugin-owned entries are only stamped when the caller vouches that the
  // baseline is manifest-adjacent to this run's plugin version (see
  // isPluginStampAttributable). "New relative to the snapshot" is not "new
  // in this release" when the snapshot skipped releases. Callers that omit
  // attributablePlugins keep legacy stamp-everything behavior.
  const attributable = options.attributablePlugins
    ? new Set(options.attributablePlugins)
    : null
  const skippedByPlugin = new Map()
  const stampable = (cmdPath, owned = pluginOwned(cmdPath)) => {
    const topLevel = cmdPath.split(' ')[1]
    if (!owned || !attributable) return true
    if (attributable.has(topLevel)) return true
    skippedByPlugin.set(topLevel, (skippedByPlugin.get(topLevel) || 0) + 1)
    return false
  }

  let overrides = {}
  if (fs.existsSync(overridesPath)) {
    try {
      overrides = JSON.parse(fs.readFileSync(overridesPath, 'utf8'))
    } catch (err) {
      console.warn(`Warning: Could not parse overrides file: ${err.message}`)
      return
    }
  }

  if (!overrides.commands) {
    overrides.commands = {}
  }

  let commandsUpdated = 0
  let flagsUpdated = 0

  // Update new commands
  if (hasNewCommands) {
    for (const newCmd of diffData.details.newCommands) {
      const cmdPath = newCmd.path
      if (!stampable(cmdPath)) continue
      if (!overrides.commands[cmdPath]) {
        overrides.commands[cmdPath] = {}
      }
      // Only set if not already set (preserve manual overrides)
      if (!overrides.commands[cmdPath].introducedInVersion) {
        overrides.commands[cmdPath].introducedInVersion = versionFor(cmdPath)
        commandsUpdated++
      }
    }
  }

  // Update new flags
  if (hasNewFlags) {
    for (const newFlag of diffData.details.newFlags) {
      const cmdPath = newFlag.commandPath
      const flagName = newFlag.flagName
      if (!stampable(cmdPath, flagPluginOwned(cmdPath, newFlag))) continue

      if (!overrides.commands[cmdPath]) {
        overrides.commands[cmdPath] = {}
      }
      if (!overrides.commands[cmdPath].flags) {
        overrides.commands[cmdPath].flags = {}
      }
      if (!overrides.commands[cmdPath].flags[flagName]) {
        overrides.commands[cmdPath].flags[flagName] = {}
      }

      // Only set if not already set (preserve manual overrides)
      if (!overrides.commands[cmdPath].flags[flagName].introducedInVersion) {
        overrides.commands[cmdPath].flags[flagName].introducedInVersion = flagVersionFor(cmdPath, newFlag)
        flagsUpdated++
      }
    }
  }

  for (const [plugin, count] of skippedByPlugin) {
    console.warn(
      `\u26a0 Skipped stamping introducedInVersion for ${count} new '${plugin}' entr${count === 1 ? 'y' : 'ies'}: ` +
      `the baseline snapshot's ${plugin} version is not the release immediately before ` +
      `${pluginVersions[plugin] || version} in the plugin manifest, so the introduction ` +
      'version cannot be attributed automatically. Attribute manually against released binaries.'
    )
  }

  if (commandsUpdated > 0 || flagsUpdated > 0) {
    fs.writeFileSync(overridesPath, JSON.stringify(overrides, null, 2), 'utf8')
    const updates = []
    if (commandsUpdated > 0) updates.push(`${commandsUpdated} new command(s)`)
    if (flagsUpdated > 0) updates.push(`${flagsUpdated} new flag(s)`)
    console.log(`Updated ${overridesPath} with introducedInVersion for ${updates.join(' and ')}`)
  }
}

/**
 * Get the latest documented version from data directory
 * @param {string} dataDir - Data directory path
 * @returns {string|null} Latest version or null
 */
function getLatestDocumentedVersion(dataDir) {
  if (!fs.existsSync(dataDir)) return null

  const files = fs.readdirSync(dataDir)
    .filter(f => f.startsWith('rpk-v') && f.endsWith('.json') && !f.includes('diff'))
    .map(f => f.replace('rpk-', '').replace('.json', ''))
    .filter(v => semver.valid(v))
    .sort((a, b) => semver.compare(b, a)) // Descending

  return files.length > 0 ? files[0] : null
}

/**
 * Common locations where tech writers might have redpanda source checked out
 */
const COMMON_SOURCE_LOCATIONS = [
  '~/redpanda/src/go/rpk',
  '~/Documents/redpanda/src/go/rpk',
  '~/repos/redpanda/src/go/rpk',
  '~/code/redpanda/src/go/rpk',
  '~/projects/redpanda/src/go/rpk',
  '../redpanda/src/go/rpk',
  '../../redpanda/src/go/rpk'
]

/**
 * Try to find a local redpanda source checkout
 * @returns {string|null} Path to rpk source directory, or null if not found
 */
function findLocalSource() {
  const homeDir = os.homedir()

  for (const location of COMMON_SOURCE_LOCATIONS) {
    const expandedPath = location.replace('~', homeDir)
    const absolutePath = path.resolve(expandedPath)
    const mainGoPath = path.join(absolutePath, 'cmd', 'rpk', 'main.go')

    if (fs.existsSync(mainGoPath)) {
      return absolutePath
    }
  }

  return null
}

/**
 * Count total commands in tree (recursive)
 * @param {Object} node - Tree node
 * @returns {number} Total command count
 */
function countCommands(node) {
  if (!node) return 0
  let count = 1 // Count this node
  if (node.commands && Array.isArray(node.commands)) {
    for (const child of node.commands) {
      count += countCommands(child)
    }
  }
  return count
}

/**
 * Update what's-new file with rpk changes from diff
 * @param {Object} diffData - Diff data from generateRpkDiff
 * @param {string} whatsNewPath - Path to what's-new.adoc file
 * @param {string} version - Version string for display
 */
/**
 * Build a predicate that reports whether a command path renders as a
 * linkable page (not excluded and not routed to partials by the overrides).
 * @param {Object|null} overridesData - Loaded overrides
 * @returns {Function} (commandPath) => boolean
 */
/**
 * Build a predicate that reports whether a command path has subcommands,
 * which determines its page location (groups render into their own dir).
 * @param {Object} tree - Full command tree
 * @returns {Function} (commandPath) => boolean
 */
function makeSubcommandPredicate(tree) {
  const commandMap = flattenToMap(tree)
  return (commandPath) => {
    const node = commandMap.get(commandPath)
    return Boolean(node && (node.commands || []).length > 0)
  }
}

function makeLinkablePredicate(overridesData) {
  const resolved = overridesData ? resolveReferences(overridesData, overridesData) : null
  return (commandPath) => {
    // rpk cloud and rpk security secret render to partials (single-sourced
    // into cloud docs), so this repo has no linkable pages for them
    if (commandPath.startsWith('rpk cloud') || commandPath.startsWith('rpk security secret')) {
      return false
    }
    if (!resolved) return true
    return !shouldExcludeCommand(resolved, commandPath) &&
      !shouldUsePartialDir(resolved, commandPath)
  }
}

// Plugin subtrees that never get a What's new block, even from their own
// plugin-release run. rpk ai's documentation home is adp-docs, and the ADP
// release notes already cover its CLI changes per release.
const WHATS_NEW_EXCLUDED_SUBTREES = ['rpk ai']

// Command subtrees a full rpk regeneration leaves out of its What's new
// block: every plugin that releases on its own cadence. Each one's changes
// are published by its plugin-release run under the plugin's own version
// (or, for rpk ai, by adp-docs), so a full run that also listed them would
// attribute them to the Redpanda release and duplicate them. Without this,
// a full run floods the Self-Managed release notes with plugin entries (an
// rpk ai rename release alone produces 21 new plus 21 removed bullets, and
// v26.3.1-rc2 listed rpk connect 4.115.1 flags as Redpanda changes).
const FULL_REGEN_WHATS_NEW_EXCLUDED_SUBTREES = REFRESHABLE_PLUGINS.map(pl => `rpk ${pl}`)

/**
 * Return a copy of diffData without entries under the excluded subtrees.
 * Commands marked asPartial in the overrides are dropped too: they render
 * only as partials single-sourced into another component (for example,
 * rpk sql for Redpanda SQL in Cloud), so they are not Self-Managed changes.
 * Only the published What's-new block filters; diff reports and PR
 * summaries keep the full picture.
 * @param {Object} diffData - Diff from generateRpkDiff
 * @param {string[]} [excluded] - Command-path prefixes to drop
 * @param {Object} [overridesData] - rpk overrides; asPartial subtrees are dropped
 * @returns {Object} Filtered copy
 */
function filterDiffForWhatsNew(diffData, excluded = FULL_REGEN_WHATS_NEW_EXCLUDED_SUBTREES, overridesData = null) {
  const resolved = overridesData ? resolveReferences(overridesData, overridesData) : null
  const outside = (cmdPath) => !excluded.some(prefix =>
    cmdPath === prefix || (typeof cmdPath === 'string' && cmdPath.startsWith(prefix + ' '))) &&
    !(resolved && typeof cmdPath === 'string' && shouldUsePartialDir(resolved, cmdPath))
  const details = diffData.details || {}
  const filteredDetails = { ...details }
  for (const key of ['newCommands', 'newlyDeprecatedCommands', 'removedCommands', 'descriptionChanges']) {
    if (Array.isArray(details[key])) filteredDetails[key] = details[key].filter(e => outside(e.path))
  }
  for (const key of ['newFlags', 'removedFlags', 'changedDefaults', 'changedFlagTypes', 'changedFlagRequirements', 'changedFlagDescriptions']) {
    if (Array.isArray(details[key])) filteredDetails[key] = details[key].filter(e => outside(e.commandPath))
  }
  return { ...diffData, details: filteredDetails }
}

/**
 * Return a copy of diffData without entries for commands and flags the
 * overrides exclude from the docs (`exclude: true`, `excludeFlags`). Those
 * have no pages, so reporting them as new or removed is noise: when the
 * excluded `rpk oxla` stub dropped out of the tree, the What's new block
 * and PR summary listed it as a removed command. Summary counts are
 * recomputed from the filtered details.
 * @param {Object} diffData - Diff from generateRpkDiff
 * @param {Object|null} overridesData - rpk overrides
 * @returns {Object} Filtered copy (the input when there are no overrides)
 */
function dropExcludedFromDiff(diffData, overridesData) {
  if (!diffData || !overridesData?.commands) return diffData
  const resolved = resolveReferences(overridesData, overridesData)
  const excludedCommand = (cmdPath) => typeof cmdPath === 'string' && shouldExcludeCommand(resolved, cmdPath)
  const excludedFlag = (cmdPath, flagName) => {
    const flags = resolved.commands[cmdPath]?.excludeFlags
    return Array.isArray(flags) && flags.includes(flagName)
  }
  const details = diffData.details || {}
  const filteredDetails = { ...details }
  for (const key of ['newCommands', 'newlyDeprecatedCommands', 'removedCommands', 'descriptionChanges']) {
    if (Array.isArray(details[key])) filteredDetails[key] = details[key].filter(e => !excludedCommand(e.path))
  }
  for (const key of ['newFlags', 'removedFlags', 'changedDefaults', 'changedFlagTypes', 'changedFlagRequirements', 'changedFlagDescriptions', 'flagDataBackfilled']) {
    if (Array.isArray(details[key])) {
      filteredDetails[key] = details[key].filter(e =>
        !excludedCommand(e.commandPath) && !(e.flagName && excludedFlag(e.commandPath, e.flagName)))
    }
  }
  const summary = { ...(diffData.summary || {}) }
  for (const key of Object.keys(summary)) {
    if (Array.isArray(filteredDetails[key])) summary[key] = filteredDetails[key].length
  }
  return { ...diffData, summary, details: filteredDetails }
}

function updateWhatsNewFile(diffData, whatsNewPath, version, options = {}) {
  // Each block opens with a "=== <version>" heading so accumulated blocks
  // (successive RCs, multiple plugin releases) never collide on section ids
  const sectionHeading = options.sectionHeading || '== Redpanda CLI'
  const whatsNewContent = generateWhatsNewSection(diffData, {
    version,
    blockLabel: version,
    ...options
  })

  const startMarker = `// AUTOGEN-RPK-CHANGES ${version} START`
  const endMarker = `// AUTOGEN-RPK-CHANGES ${version} END`
  const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

  if (!whatsNewContent) {
    // A re-run for a version that now has nothing to publish (for example,
    // every change was filtered out as asPartial) must remove that version's
    // earlier block, or the page keeps publishing what the filter excluded.
    if (fs.existsSync(whatsNewPath)) {
      const existing = fs.readFileSync(whatsNewPath, 'utf8')
      if (existing.includes(startMarker)) {
        const blockRe = new RegExp(`\\n*${escapeRe(startMarker)}[\\s\\S]*?${escapeRe(endMarker)}\\n*`)
        let updated = existing.replace(blockRe, '\n\n')
        // Drop the section heading too if the block was all it held, so no
        // empty heading is left on the page.
        const emptySectionRe = new RegExp(`^${escapeRe(sectionHeading)}[^\\n]*\\n\\s*(?=^== |(?![\\s\\S]))`, 'm')
        updated = updated.replace(emptySectionRe, '')
        fs.writeFileSync(whatsNewPath, updated.replace(/\s*$/, '\n'), 'utf8')
        console.log(`Removed ${version} block from what's-new file (no changes left to publish): ${whatsNewPath}`)
        return
      }
    }
    console.log('No Redpanda CLI changes to add to what\'s new')
    return
  }

  if (!fs.existsSync(whatsNewPath)) {
    console.warn(`Warning: what's-new file not found: ${whatsNewPath}`)
    console.log('Generated what\'s-new content:')
    console.log(whatsNewContent)
    return
  }

  const existingContent = fs.readFileSync(whatsNewPath, 'utf8')

  // Version-scoped marker block: re-runs for the same version replace their
  // own block, and later versions (for example, successive RCs in a beta
  // cycle, or plugin releases) append their own blocks inside the existing
  // Redpanda CLI section instead of being dropped. Writers can edit or
  // remove blocks freely; the automation only ever touches content between
  // its own markers for the same version label.
  const sectionBody = whatsNewContent.replace(/^== [^\n]*\n+/, '')
  const block = `${startMarker}\n${sectionBody.trimEnd()}\n${endMarker}`

  if (existingContent.includes(startMarker)) {
    // Replace this version's existing block (idempotent re-runs)
    const blockRe = new RegExp(`${escapeRe(startMarker)}[\\s\\S]*?${escapeRe(endMarker)}`)
    const updatedContent = existingContent.replace(blockRe, block)
    fs.writeFileSync(whatsNewPath, updatedContent, 'utf8')
    console.log(`Refreshed existing ${version} block in what's-new file: ${whatsNewPath}`)
    return
  }

  const headingMatch = existingContent.match(new RegExp(`^${escapeRe(sectionHeading)}[^\\n]*$`, 'm'))
  if (headingMatch) {
    // Append this version's block at the end of the existing section, just
    // before the next level-2 heading (or end of file)
    const sectionStart = headingMatch.index + headingMatch[0].length
    const rest = existingContent.slice(sectionStart)
    const nextHeading = rest.search(/\n== /)
    const insertAt = nextHeading === -1 ? existingContent.length : sectionStart + nextHeading
    const before = existingContent.slice(0, insertAt).replace(/\s*$/, '\n\n')
    // A single newline here leaves the appended block's end marker comment
    // directly above the next `== ` heading with no blank line between them.
    // AsciiDoc comments don't terminate the preceding list block, so the
    // heading is swallowed as literal list-item text instead of rendering
    // as a heading. Needs the same blank-line separator as `before`.
    const after = existingContent.slice(insertAt).replace(/^\n*/, '\n\n')
    fs.writeFileSync(whatsNewPath, `${before}${block}${after}`, 'utf8')
    console.log(`Appended ${version} block to the "${sectionHeading}" section in: ${whatsNewPath}`)
    return
  }

  // Find a good insertion point - before the last section or at the end
  // Look for a pattern like "== New configuration properties" or similar
  const insertionPatterns = [
    /^== New configuration properties/m,
    /^== Deprecations/m,
    /^== Bug fixes/m,
    /^== See also/m
  ]

  let insertIndex = -1
  for (const pattern of insertionPatterns) {
    const match = existingContent.match(pattern)
    if (match) {
      insertIndex = match.index
      break
    }
  }

  const fullSection = `${sectionHeading}\n\n${block}\n`

  let updatedContent
  if (insertIndex > 0) {
    // Insert before the matched section
    updatedContent = existingContent.slice(0, insertIndex) +
      fullSection + '\n' +
      existingContent.slice(insertIndex)
  } else {
    // Append at the end
    updatedContent = existingContent.replace(/\s*$/, '\n\n') + fullSection
  }

  fs.writeFileSync(whatsNewPath, updatedContent, 'utf8')
  console.log(`Created "${sectionHeading}" section in what's-new file: ${whatsNewPath}`)
}

/**
 * Build an rpk binary natively from Go source.
 * @param {string} sourcePath - Path to rpk Go source directory (src/go/rpk)
 * @param {string} outPath - Where to write the binary
 * @returns {string} Path to the built binary
 */
function buildRpkBinary(sourcePath, outPath) {
  const goCheck = spawnSync('go', ['version'], { encoding: 'utf8', timeout: 5000 })
  if (goCheck.status !== 0) {
    throw new Error(
      'Go is required to build rpk from source but was not found.\n' +
      'Install Go from https://go.dev/ and ensure it\'s in your PATH.'
    )
  }

  const installedGoVersion = parseGoVersion(goCheck.stdout)
  const requiredGoVersion = getRequiredGoVersion(sourcePath)
  if (installedGoVersion && requiredGoVersion &&
      !checkGoVersionSufficient(installedGoVersion, requiredGoVersion)) {
    throw new Error(
      `Go version mismatch: installed ${installedGoVersion}, required >= ${requiredGoVersion}\n` +
      `The rpk source (go.mod) requires Go ${requiredGoVersion} or newer.`
    )
  }

  console.log(`Building rpk from source at ${sourcePath}...`)
  const buildResult = spawnSync('go', ['build', '-o', outPath, './cmd/rpk'], {
    cwd: sourcePath,
    encoding: 'utf8',
    timeout: 300000
  })

  if (buildResult.status !== 0) {
    throw new Error(`Failed to build rpk from source: ${buildResult.stderr}`)
  }

  return outPath
}

/**
 * Download the official rpk release binary for the current platform from the
 * rpk distribution CDN (https://rpk.redpanda.com). GA and RC tags are both
 * published there; no token is needed. See cli-utils/rpk-cdn.js for the
 * layout and the verification rules.
 * @param {string} tag - Release tag (e.g., v26.1.12, v26.2.1-rc2)
 * @param {string} destDir - Directory to download and extract into
 * @returns {string|null} Path to the extracted binary, or null if the CDN has
 *   no build for the tag (HTTP 403/404; caller falls back to a source build).
 *   Throws on a checksum mismatch or an archive with no rpk binary.
 */
function downloadRpkRelease(tag, destDir) {
  return downloadRpkBinary(tag, destDir)
}

/**
 * Get an rpk binary matching the given version.
 * Prefers the official release download: GA and RC tags are published to
 * https://rpk.redpanda.com/v<tag>/ with no token needed. Falls back to
 * building from source at the tag (private clone, token required) when the
 * CDN has no build; vdev always builds from source.
 * @param {string} rpkVersion - Version tag from the snapshot (e.g., v26.1.12, v26.2.1-rc2)
 * @param {Object} [options]
 * @param {string} [options.rpkBin] - Existing binary to use, skipping download/build
 * @returns {string} Path to an rpk binary
 */
function acquireRpkBinary(rpkVersion, options = {}) {
  const { rpkBin } = options

  if (rpkBin) {
    const binPath = path.resolve(rpkBin)
    if (!fs.existsSync(binPath)) {
      throw new Error(`rpk binary not found: ${binPath}`)
    }
    console.log(`Using provided rpk binary: ${binPath}`)
    return binPath
  }

  const tag = rpkVersion.startsWith('v') ? rpkVersion : `v${rpkVersion}`

  if (!RPK_RELEASE_TAG_RE.test(tag) && tag !== 'vdev') {
    throw new Error(
      `Cannot acquire an rpk binary for version '${rpkVersion}'.\n` +
      'The snapshot\'s rpk_version is not a release tag. ' +
      'Pass --rpk-bin <path> to use a local rpk binary instead.'
    )
  }

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rpk-bin-'))

  // GA and RC tags both have a build on the CDN; only branches do not
  if (RPK_RELEASE_TAG_RE.test(tag)) {
    const downloaded = downloadRpkRelease(tag, workDir)
    if (downloaded) {
      return downloaded
    }
    console.log('Falling back to building rpk from source...')
  } else {
    console.log(`${tag} has no build on ${RPK_CDN_BASE} (branches build from source)...`)
  }

  const sourceRef = tag === 'vdev' ? 'dev' : tag
  const sourcePath = prepareSourceFromRef(sourceRef, null)
  try {
    return buildRpkBinary(sourcePath, path.join(workDir, 'rpk'))
  } catch (nativeErr) {
    // Local Go older than go.mod requires is common on laptops; the --ref
    // path already tolerates this by building in a container, so do the same
    // here when Docker is available
    const dockerCheck = spawnSync('docker', ['info'], { encoding: 'utf8', timeout: 10000 })
    if (dockerCheck.status !== 0) {
      throw new Error(
        `${nativeErr.message}\n` +
        'Docker is not available for a container build either. ' +
        'Update Go, start Docker, or pass --rpk-bin <path> to use an existing rpk binary.'
      )
    }
    console.warn(`Native build failed (${nativeErr.message.split('\n')[0]}); building in a container...`)
    const goVersion = getRequiredGoVersion(sourcePath)
    const goImage = goVersion ? `golang:${goVersion}` : 'golang:1'
    // Cross-compile for the HOST platform: the container reports
    // GOOS=linux, and a linux binary dies silently when executed on the
    // macOS host that needs it for plugin installs (review finding on the
    // 5.3.0 train). rpk builds with CGO disabled, so cross-compilation
    // from the linux container is safe.
    // Only macOS and Linux hosts are supported: mapping anything else to
    // linux would hand a Windows host an unrunnable binary, the exact bug
    // class the cross-compile fixes (review finding on #238).
    if (process.platform !== 'darwin' && process.platform !== 'linux') {
      throw new Error(
        `${nativeErr.message}\n` +
        `Container fallback does not support host platform "${process.platform}". ` +
        'Update Go, or pass --rpk-bin <path> to use an existing rpk binary.'
      )
    }
    const hostGoos = process.platform === 'darwin' ? 'darwin' : 'linux'
    const hostGoarch = process.arch === 'arm64' ? 'arm64' : 'amd64'
    const buildResult = spawnSync('docker', [
      'run', '--rm',
      '-e', `GOOS=${hostGoos}`,
      '-e', `GOARCH=${hostGoarch}`,
      '-e', 'CGO_ENABLED=0',
      '-v', `${path.resolve(sourcePath)}:/rpk-source:ro`,
      '-v', `${workDir}:/out`,
      '-w', '/rpk-source',
      goImage,
      'go', 'build', '-o', '/out/rpk', './cmd/rpk'
    ], { encoding: 'utf8', timeout: 600000 })
    const binPath = path.join(workDir, 'rpk')
    if (buildResult.status !== 0 || !fs.existsSync(binPath)) {
      throw new Error(`Container build failed: ${buildResult.stderr || 'no binary produced'}`)
    }
    return binPath
  }
}

/**
 * Look up the latest published version of a plugin from its manifest.
 * @param {string} plugin - rpk command name (ai, connect, k8s, check)
 * @returns {string|null} Latest version, or null if unavailable
 */
function fetchLatestPluginVersion(plugin) {
  const slug = PLUGIN_MANIFEST_SLUGS[plugin] || plugin
  const result = spawnSync('curl', [
    '-fsSL', '--retry', '3', '--connect-timeout', '15', '--max-time', '30',
    `${PLUGIN_MANIFEST_HOST}/${slug}/manifest.json`
  ], { encoding: 'utf8', timeout: 60000 })

  if (result.status !== 0) {
    console.warn(`Could not fetch plugin manifest for ${plugin} (slug: ${slug})`)
    return null
  }

  try {
    const manifest = JSON.parse(result.stdout)
    const latest = (manifest.archives || []).find(a => a.is_latest)
    return latest ? latest.version : null
  } catch (err) {
    console.warn(`Could not parse plugin manifest for ${plugin}: ${err.message}`)
    return null
  }
}

/**
 * Fetch the ordered list of published versions for a plugin from its
 * manifest. Cached per plugin for the process lifetime.
 * @param {string} plugin - rpk command name (ai, connect, k8s, check)
 * @returns {string[]|null} Versions in manifest (release) order, or null
 */
const pluginManifestVersionsCache = new Map()
function fetchPluginManifestVersions(plugin) {
  if (pluginManifestVersionsCache.has(plugin)) {
    return pluginManifestVersionsCache.get(plugin)
  }
  const slug = PLUGIN_MANIFEST_SLUGS[plugin] || plugin
  const result = spawnSync('curl', [
    '-fsSL', '--retry', '3', '--connect-timeout', '15', '--max-time', '30',
    `${PLUGIN_MANIFEST_HOST}/${slug}/manifest.json`
  ], { encoding: 'utf8', timeout: 60000 })
  let versions = null
  if (result.status === 0) {
    try {
      versions = (JSON.parse(result.stdout).archives || []).map(a => a.version)
    } catch (err) {
      console.warn(`Could not parse plugin manifest for ${plugin}: ${err.message}`)
    }
  } else {
    console.warn(`Could not fetch plugin manifest for ${plugin} (slug: ${slug})`)
  }
  pluginManifestVersionsCache.set(plugin, versions)
  return versions
}

/**
 * Decide whether new commands under a plugin can truthfully be attributed
 * to newVersion: only when the baseline snapshot recorded the plugin
 * version AND that version is the release immediately before newVersion in
 * the plugin's manifest. Any gap means a "new" command may have shipped in
 * an intermediate release, so a stamp would fabricate history (30 rpk ai
 * commands were once labeled 0.2.32 when they shipped in 0.2.26/0.2.28).
 * @param {string} plugin - rpk command name
 * @param {string|undefined} oldVersion - Plugin version recorded in the
 *   baseline snapshot's plugin_versions, if any
 * @param {string} newVersion - Plugin version in this run
 * @returns {boolean}
 */
function isPluginStampAttributable(plugin, oldVersion, newVersion) {
  if (!oldVersion || !newVersion) return false
  if (oldVersion === newVersion) return true
  const versions = fetchPluginManifestVersions(plugin)
  if (!versions) return false
  const oldIdx = versions.indexOf(oldVersion)
  const newIdx = versions.indexOf(newVersion)
  return oldIdx !== -1 && newIdx === oldIdx + 1
}

/**
 * Compute the set of plugins whose new commands may be stamped this run.
 * @param {Object} oldPluginVersions - plugin_versions from the baseline snapshot
 * @param {Object} newPluginVersions - plugin_versions for this run
 * @returns {Set<string>}
 */
function attributablePluginSet(oldPluginVersions = {}, newPluginVersions = {}) {
  const attributable = new Set()
  for (const plugin of Object.keys(newPluginVersions)) {
    if (isPluginStampAttributable(plugin, oldPluginVersions[plugin], newPluginVersions[plugin])) {
      attributable.add(plugin)
    }
  }
  return attributable
}

/**
 * Check whether a plugin node contains real plugin commands, as opposed to
 * only the install/uninstall/upgrade shim compiled into rpk itself.
 * @param {Object} node - Top-level command node for the plugin
 * @returns {boolean}
 */
function pluginNodeHasRealCommands(node) {
  return (node.commands || []).some(c => !PLUGIN_SHIM_SUBCOMMANDS.has(c.name))
}

/**
 * Whether a plugin install resolved a binary. A node with real commands
 * shows it did. A root-only plugin such as rpk check has none, so check
 * for the managed binary in the install's HOME instead.
 * @param {string} plugin - rpk command name (ai, connect, k8s, check)
 * @param {Object} node - Top-level command node for the plugin
 * @param {string} homeDir - HOME the install ran with
 * @returns {boolean}
 */
function pluginInstalled(plugin, node, homeDir) {
  if (pluginNodeHasRealCommands(node)) return true
  if (!ROOT_ONLY_PLUGINS.has(plugin)) return false
  const slug = PLUGIN_MANIFEST_SLUGS[plugin] || plugin
  return fs.existsSync(path.join(homeDir, '.local', 'bin', `.rpk.managed-${slug}`))
}

/**
 * Replace a plugin's top-level node in a command tree.
 * Replace-only: throws if the plugin is not already present, so a refresh
 * can never introduce a command that the snapshot's rpk version lacks.
 * @param {Object} tree - Full command tree (root node)
 * @param {string} plugin - rpk command name
 * @param {Object} freshNode - Replacement node
 * @returns {Object} New tree with the node replaced
 */
function splicePluginNode(tree, plugin, freshNode) {
  const commands = tree.commands || []
  if (!commands.some(c => c.name === plugin)) {
    throw new Error(`Cannot splice plugin '${plugin}': not present in the base tree`)
  }
  return {
    ...tree,
    commands: commands.map(c => (c.name === plugin ? freshNode : c))
  }
}

/**
 * Carry a snapshot's recorded Linux-only command list onto a working tree.
 * The list comes from scanning Go build tags in the rpk source, which
 * from-json runs (including --plugin refreshes) never see, so it can only be
 * inherited from the existing snapshot. Without it the refreshed snapshot
 * would lose its platform markers for every future from-json run.
 * @param {Object} tree - Working command tree (root node)
 * @param {Object} [fallbackTree] - Tree to inherit linux_only_commands from
 *   when the working tree does not carry the field itself
 * @returns {Object} Tree that carries linux_only_commands when available
 */
function preserveLinuxOnlyCommands(tree, fallbackTree) {
  if (!tree || tree.linux_only_commands) return tree
  const inherited = fallbackTree && fallbackTree.linux_only_commands
  if (!inherited) return tree
  return { ...tree, linux_only_commands: [...inherited] }
}

/**
 * Parse the local "Flags:" section of cobra --help output into flag objects
 * matching the shape rpk --print-tree emits for compiled-in commands.
 * The "Global Flags:" section is skipped unless asked for with
 * `section: 'Global Flags'`: a plugin binary lists its own persistent flags
 * there (rpk's globals are not in it), and enrichPluginTreeWithFlags puts
 * them on the plugin root.
 * @param {string} helpText - Output of `rpk <command> --help`
 * @param {Object} [options]
 * @param {string} [options.section='Flags'] - Section heading to read
 * @returns {Array<Object>} Flags: { name, shorthand?, type, description, default? }
 */
function parseCobraFlags(helpText, { section = 'Flags' } = {}) {
  const lines = (helpText || '').split('\n')
  const start = lines.findIndex(l => l.replace(/\s+$/, '') === `${section}:`)
  if (start === -1) return []

  const flags = []
  let flagIndent = null
  // Set while skipping --help: its description can wrap onto the next line
  // ("-h, --help" then "help for create"), and that line must not be read
  // as a continuation of the flag before it.
  let skipping = false
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i]
    if (/^\S/.test(line)) break // next section (Global Flags:, Use "...", ...)
    if (line.trim() === '') break

    // The value name can be several words: pflag uses a backquoted word in
    // the usage as the name (rpai's `--rpai-environment env use`)
    const m = line.match(/^\s+(?:-(\w),\s+)?--([\w.-]+)(?: (\S+(?: \S+)*))?\s{2,}(.*)$/)
    if (m) {
      const [, shorthand, name, valueType, desc] = m
      skipping = name === 'help'
      if (skipping) continue
      flagIndent = line.search(/\S/)
      const flag = {
        name,
        type: valueType || 'bool',
        description: desc.trim()
      }
      if (shorthand) flag.shorthand = shorthand
      const def = flag.description.match(/\s*\(default (.+)\)$/)
      if (def) {
        flag.default = def[1]
        flag.description = flag.description.slice(0, def.index).trim()
      }
      flags.push(flag)
    } else if (skipping) {
      continue
    } else if (flags.length > 0 && flagIndent !== null && line.search(/\S/) > flagIndent) {
      // Wrapped description continuation: any line indented deeper than the
      // flag column that did not parse as a flag. Continuations can begin
      // with flag-looking tokens ("(alias: --x-ref)" wraps to "--x-ref)"),
      // so no dash guard — a genuine flag line always matches the regex
      // above first.
      const last = flags[flags.length - 1]
      last.description = `${last.description} ${line.trim()}`.trim()
      const def = last.description.match(/\s*\(default (.+)\)$/)
      if (def) {
        last.default = def[1]
        last.description = last.description.slice(0, def.index).trim()
      }
    }
  }
  return flags
}

/**
 * Parse the OPTIONS section of urfave/cli --help output (Redpanda Connect)
 * into the same flag shape as parseCobraFlags. Entries look like:
 *   --log.level value                     override the configured log level
 *   --set value, -s value [ --set value, -s value ]   set a field ...
 *   --chilled                             continue ... (default: false)
 * The GLOBAL OPTIONS section is skipped, matching the cobra handling.
 * @param {string} helpText - Output of `rpk <command> --help`
 * @returns {Array<Object>} Flags: { name, shorthand?, type, description, default? }
 */
function parseUrfaveFlags(helpText) {
  const lines = (helpText || '').split('\n')
  const start = lines.findIndex(l => /^OPTIONS:\s*$/.test(l))
  if (start === -1) return []

  const flags = []
  let urfaveIndent = null
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i]
    if (/^\S/.test(line)) break // next section (GLOBAL OPTIONS:, ...)
    if (line.trim() === '') break

    const m = line.match(/^\s{2,}(--\S[^\s]*(?:[^ ]| (?!\s))*)\s{2,}(.*)$/)
    if (m) {
      const [, spec, desc] = m
      const nameMatch = spec.match(/^--([\w.-]+)/)
      if (!nameMatch) continue
      const name = nameMatch[1]
      if (name === 'help') continue
      urfaveIndent = line.search(/\S/)

      const flag = { name, description: desc.trim() }
      const shorthandMatch = spec.match(/,\s+-(\w)\b/)
      if (shorthandMatch) flag.shorthand = shorthandMatch[1]

      const repeatable = spec.includes('[ --')
      const hasValue = new RegExp(`^--${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s+\\S`).test(spec)
      flag.type = repeatable ? 'strings' : (hasValue ? 'string' : 'bool')

      const def = flag.description.match(/\s*\(default:\s*(.+?)\)$/)
      if (def) {
        flag.default = def[1]
        flag.description = flag.description.slice(0, def.index).trim()
      }
      // urfave/cli help prints no value type. A value flag whose default is
      // a whole number is an IntFlag (blobl --threads, --max-token-length);
      // a StringFlag prints a non-empty default in quotes.
      if (flag.type === 'string' && /^-?\d+$/.test(flag.default || '')) flag.type = 'int'
      flags.push(flag)
    } else if (flags.length > 0 && urfaveIndent !== null && line.search(/\S/) > urfaveIndent) {
      // Continuation lines may begin with flag-looking tokens; see the
      // cobra parser above for why there is no dash guard
      const last = flags[flags.length - 1]
      last.description = `${last.description} ${line.trim()}`.trim()
      const def = last.description.match(/\s*\(default:\s*(.+?)\)$/)
      if (def) {
        last.default = def[1]
        last.description = last.description.slice(0, def.index).trim()
      }
    }
  }
  return flags
}

/**
 * Parse flags from --help output regardless of CLI framework: cobra prints a
 * "Flags:" section (rpk ai, k8s, check), urfave/cli prints "OPTIONS:"
 * (Redpanda Connect).
 * @param {string} helpText
 * @returns {Array<Object>}
 */
function parseHelpFlags(helpText) {
  if (/^Flags:\s*$/m.test(helpText || '')) return parseCobraFlags(helpText)
  if (/^OPTIONS:\s*$/m.test(helpText || '')) return parseUrfaveFlags(helpText)
  return []
}

/**
 * Positional arguments from the Usage line of a command's cobra --help
 * output. For `rpai agent get <name> [flags]` and the argument path
 * ['ai', 'agent', 'get'], returns '<name>'. The line may start with the
 * plugin's own binary name, so the command is found by the path after the
 * plugin's name. Returns null when the line has no arguments, when the
 * path cannot be found in it, and for urfave/cli help, whose USAGE line
 * gives a generic [arguments...] rather than the command's arguments.
 * @param {string} helpText
 * @param {string[]} argPath - Argument path, plugin name first
 * @returns {string|null}
 */
function parseCobraUsageArgs(helpText, argPath) {
  const m = /^Usage:[ \t]*\n[ \t]+(\S.*)$/m.exec(helpText || '')
  if (!m) return null
  const sub = argPath.slice(1)
  if (sub.length === 0) return null
  const words = m[1].trim().split(/\s+/)
  for (let i = 0; i + sub.length <= words.length; i++) {
    if (sub.every((w, k) => words[i + k] === w)) {
      // cobra prints `<path> [command]` as the first line for a command
      // that only groups subcommands
      const args = words.slice(i + sub.length).filter(w => w !== '[flags]' && w !== '[command]')
      return args.length > 0 ? args.join(' ') : null
    }
  }
  return null
}

/**
 * Add positional arguments from --help to a command's usage, when the
 * tree's usage has none. rpk puts them in --print-tree when the plugin
 * sends a `use` line in --help-autocomplete; older rpk and plugin versions
 * give only `rpk <path> [flags]`. A usage that already has more than the
 * command path and [flags] is left as it is.
 * @param {Object} cmd - The command's tree node (mutated)
 * @param {string[]} argPath - Argument path, plugin name first
 * @param {string} helpText - The command's --help output
 * @returns {boolean} Whether the usage changed
 */
// Whether a command's usage is only its path, with or without [flags]
function usageHasNoArgs(cmd, argPath) {
  const base = ['rpk', ...argPath].join(' ')
  const usage = (cmd.usage || '').trim()
  return !usage || usage === base || usage === `${base} [flags]`
}

function fillUsageArgsFromHelp(cmd, argPath, helpText) {
  if (!usageHasNoArgs(cmd, argPath)) return false
  const base = ['rpk', ...argPath].join(' ')
  const usage = (cmd.usage || '').trim()
  const args = parseCobraUsageArgs(helpText, argPath)
  if (!args) return false
  cmd.usage = `${base} ${args}${usage.endsWith('[flags]') ? ' [flags]' : ''}`
  return true
}

/**
 * Fill in flags for plugin subtree commands by running `--help` per command.
 * Plugin subcommand nodes come from the plugin's --help-autocomplete output,
 * which carries no flag information, so without this every plugin command
 * page renders with an empty flags section. Nodes that already have flags
 * (the install/uninstall/upgrade shim compiled into rpk) are left alone.
 * The same --help output also gives the command's positional arguments
 * when the tree's usage leaves them out (see fillUsageArgsFromHelp).
 * Help failures are non-fatal: the affected command keeps an empty list.
 * @param {Object} node - The plugin's top-level command node (mutated)
 * @param {Function} execHelp - (argPath: string[]) => string|null, returns
 *   the help text for `rpk <argPath...> --help`
 * @returns {number} Number of commands enriched
 */
function enrichPluginTreeWithFlags(node, execHelp) {
  let enriched = 0
  // The plugin's persistent flags, from the "Global Flags:" section of each
  // subcommand's cobra help. `rpk <plugin> --help` prints rpk's own help, so
  // the plugin root never lists them itself. Only flags every subcommand
  // lists belong to the whole plugin; a command group's persistent flags
  // show up only under that group.
  let pluginGlobals = null
  const walk = (cmd, argPath) => {
    if (!cmd.flags || cmd.flags.length === 0) {
      const helpText = execHelp(argPath)
      if (helpText) {
        fillUsageArgsFromHelp(cmd, argPath, helpText)
        const flags = parseHelpFlags(helpText)
        if (flags.length > 0) {
          cmd.flags = flags
          enriched++
        }
        // The shim's help is rpk's own, whose Global Flags are rpk's
        const isShim = argPath.length === 2 && PLUGIN_SHIM_SUBCOMMANDS.has(argPath[1])
        if (argPath.length > 1 && !isShim && /^Global Flags:\s*$/m.test(helpText)) {
          const globals = parseCobraFlags(helpText, { section: 'Global Flags' })
          pluginGlobals = pluginGlobals === null
            ? globals
            : pluginGlobals.filter(g => globals.some(f => f.name === g.name))
        }
      }
    }
    for (const child of cmd.commands || []) {
      walk(child, [...argPath, child.name])
    }
  }
  walk(node, [node.name])
  if (pluginGlobals && pluginGlobals.length > 0 && (!node.flags || node.flags.length === 0)) {
    // Marked so the diff can tell them from flags rpk defines on the root
    node.flags = pluginGlobals.map(f => ({ ...f, plugin_global: true }))
    enriched++
  }
  return enriched
}

/**
 * Whether the tree already carries the plugin's own flags. rpk includes
 * them in --print-tree, marked "from_plugin": true, when the plugin lists
 * them in its --help-autocomplete output; older rpk or plugin versions give
 * none. The marker is what tells them apart from flags rpk defines on the
 * same commands, such as rpk's own --version on rpk check.
 * @param {Object} node - The plugin's top-level command node
 * @returns {boolean}
 */
function pluginTreeHasFlags(node) {
  const any = (cmd) => (cmd.flags || []).some(f => f.from_plugin === true) || (cmd.commands || []).some(any)
  return any(node)
}

/**
 * Add positional arguments from --help to the commands of a plugin whose
 * flags come from the tree, when the tree's usage has none (a plugin that
 * lists flags but not `use` in --help-autocomplete). Runs --help only for
 * those commands, and never for the plugin root or rpk's install shim.
 * @param {Object} node - The plugin's top-level command node (mutated)
 * @param {Function} execHelp - See enrichPluginTreeWithFlags
 */
function fillTreeUsageArgsFromHelp(node, execHelp) {
  const walk = (cmd, argPath) => {
    if (usageHasNoArgs(cmd, argPath)) {
      const helpText = execHelp(argPath)
      if (helpText) fillUsageArgsFromHelp(cmd, argPath, helpText)
    }
    for (const child of cmd.commands || []) walk(child, [...argPath, child.name])
  }
  for (const child of node.commands || []) {
    if (!PLUGIN_SHIM_SUBCOMMANDS.has(child.name)) walk(child, [node.name, child.name])
  }
}

/**
 * Make sure a plugin's commands have their flags. When the tree already
 * carries them, use it as is: a command with no flags then really has none,
 * so no flags are scraped, though --help still fills in usage arguments the
 * tree leaves out. Otherwise fall back to parsing each command's --help
 * output.
 * @param {Object} node - The plugin's top-level command node (mutated)
 * @param {Function} execHelp - See enrichPluginTreeWithFlags
 * @returns {{source: 'tree'|'help'|'none', enriched: number}} Where the flags
 *   came from, and how many commands got flags from --help
 */
function fillPluginFlags(node, execHelp) {
  if (pluginTreeHasFlags(node)) {
    fillTreeUsageArgsFromHelp(node, execHelp)
    return { source: 'tree', enriched: 0 }
  }
  const enriched = enrichPluginTreeWithFlags(node, execHelp)
  return { source: enriched > 0 ? 'help' : 'none', enriched }
}

/**
 * Where each plugin's flags came from, for the snapshot. A build path that
 * filled flags records its own sources; any plugin it did not cover, such as
 * every plugin in a native build or rpk check, which has no subcommands, is
 * read from the final tree: 'tree' when it carries the plugin's from_plugin
 * flags, 'none' when the plugin has commands but no flags from either source.
 * @param {Object} tree - Final command tree (root node)
 * @param {Object} [sources] - Sources the build path recorded
 * @returns {Object} Sources keyed by plugin
 */
function pluginFlagSourcesFromTree(tree, sources = {}) {
  const out = { ...sources }
  for (const plugin of KNOWN_PLUGINS) {
    if (out[plugin]) continue
    const node = ((tree && tree.commands) || []).find(c => c.name === plugin)
    if (!node) continue
    if (pluginTreeHasFlags(node)) out[plugin] = 'tree'
    else if (pluginNodeHasRealCommands(node)) out[plugin] = 'none'
  }
  return out
}

/**
 * Replace a HOME directory in rpk output with `~`. A plugin can report a
 * default under HOME, such as rpk ai's `--rpai-config`, and each build path
 * runs with a different HOME (a new temporary HOME per refresh, /root in the
 * Docker build, the caller's HOME in a native build), so the raw path would
 * change the snapshot between runs. Covers the path as given and as
 * resolved (on macOS, /var/folders is /private/var/folders). Only a whole
 * path segment matches, so a HOME of /root leaves /rootfs alone.
 * @param {string} text - rpk output
 * @param {string} homeDir - HOME the command ran with
 * @returns {string}
 */
function replaceHomeDir(text, homeDir) {
  if (!text || !homeDir || homeDir === '/') return text
  const homes = new Set([homeDir])
  try { homes.add(fs.realpathSync(homeDir)) } catch (_) {}
  let out = text
  for (const home of [...homes].sort((a, b) => b.length - a.length)) {
    const escaped = home.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    // The path starts after anything but a path character, and ends at a
    // separator, a quote, whitespace, a JSON escape, a closing bracket or
    // the end of the text
    out = out.replace(new RegExp(`(?<![\\w./-])${escaped}(?=[/\\s"'\\\\)\\]]|$)`, 'gm'), '~')
  }
  return out
}

/**
 * Carry a plugin's subtree forward from the baseline snapshot when its
 * install failed during a full regeneration. A failed install leaves only
 * the install/uninstall/upgrade shim in the tree, so saving that tree would
 * drop every plugin command from the snapshot, the published attachment and
 * plugin_versions. The baseline subtree is still what that plugin version
 * documents, so it is kept, with this run's shim commands (they ship in rpk)
 * in place of the baseline's.
 * @param {Object} tree - Full command tree from this run (root node)
 * @param {Object|Object[]|null} baseline - Previous snapshot JSON (raw_tree,
 *   plugin_versions, plugin_flag_sources), or several in order of preference.
 *   Each plugin is restored from the first one that has its commands.
 * @param {string[]} failedPlugins - Plugins whose install failed
 * @returns {{ tree: Object, carried: Array<{plugin: string, version: string|null, flagSource: string|null}>, dropped: string[] }}
 *   carried: plugins restored from the baseline; dropped: failed plugins the
 *   baseline could not restore
 */
function carryForwardFailedPlugins(tree, baseline, failedPlugins = []) {
  const carried = []
  const dropped = []
  if (!failedPlugins.length) return { tree, carried, dropped }
  const baselines = (Array.isArray(baseline) ? baseline : [baseline]).filter(Boolean)
  const pluginNodeIn = (snapshot, plugin) => {
    const baseTree = snapshot.raw_tree || snapshot.tree
    const base = baseTree && (baseTree.commands || []).find(c => c.name === plugin)
    const baseHasPlugin = base && (
      pluginNodeHasRealCommands(base) ||
      (ROOT_ONLY_PLUGINS.has(plugin) && (base.flags || []).some(f => f.from_plugin === true))
    )
    return baseHasPlugin ? base : null
  }
  let out = tree
  for (const plugin of failedPlugins) {
    const current = (out.commands || []).find(c => c.name === plugin)
    // A snapshot saved by an earlier failed run holds only the shim, so look
    // past it to the next baseline
    const source = baselines.find(snapshot => pluginNodeIn(snapshot, plugin))
    const base = source && pluginNodeIn(source, plugin)
    if (!current || !base) {
      dropped.push(plugin)
      continue
    }
    const shims = (current.commands || []).filter(c => PLUGIN_SHIM_SUBCOMMANDS.has(c.name))
    const restored = JSON.parse(JSON.stringify(base))
    restored.commands = [
      ...(restored.commands || []).filter(c => !PLUGIN_SHIM_SUBCOMMANDS.has(c.name)),
      ...shims
    ].sort((a, b) => a.name.localeCompare(b.name))
    out = splicePluginNode(out, plugin, restored)
    carried.push({
      plugin,
      version: (source.plugin_versions && source.plugin_versions[plugin]) || null,
      flagSource: (source.plugin_flag_sources && source.plugin_flag_sources[plugin]) || null
    })
  }
  return { tree: out, carried, dropped }
}

/**
 * Record the version of each plugin that actually installed during a full
 * build (`rpk <plugin> install` resolves the manifest's latest, so the
 * manifest lookup reflects what the tree contains). Shim-only plugins
 * (failed installs) are skipped: their subtree carries no plugin commands.
 * A root-only plugin such as rpk check has no subcommands, so it counts as
 * installed when its install succeeded or the tree carries its flags.
 * @param {Object} tree - Full command tree (root node)
 * @param {Object} [options]
 * @param {Object} [options.pluginPins] - Pinned versions keyed by plugin
 * @param {string[]} [options.installedPlugins] - Plugins whose install succeeded
 * @param {Function} [options.fetchLatest] - (plugin) => latest version or null
 * @returns {Object} Versions keyed by rpk command name
 */
function recordPluginVersions(tree, { pluginPins = {}, installedPlugins = [], fetchLatest = fetchLatestPluginVersion } = {}) {
  const pluginVersions = {}
  for (const pluginName of REFRESHABLE_PLUGINS) {
    const node = (tree.commands || []).find(c => c.name === pluginName)
    if (!node) continue
    const installed = pluginNodeHasRealCommands(node) || (
      ROOT_ONLY_PLUGINS.has(pluginName) &&
      (installedPlugins.includes(pluginName) || (node.flags || []).some(f => f.from_plugin === true))
    )
    if (!installed) continue
    const installedVersion = pluginPins[pluginName] || fetchLatest(pluginName)
    if (installedVersion) {
      pluginVersions[pluginName] = installedVersion
    }
  }
  return pluginVersions
}

/**
 * Whether a directory holds an rpk plugin: an executable named .rpk-<name>,
 * .rpk.ac-<name> or .rpk.managed-<name>, the names rpk looks for.
 * @param {string} dir - Directory from PATH
 * @returns {boolean}
 */
function dirHasRpkPlugins(dir) {
  let entries
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true })
  } catch (_) {
    return false
  }
  return entries.some(e => !e.isDirectory() && /^\.rpk(\.ac|\.managed)?-./.test(e.name))
}

/**
 * Environment for a plugin refresh. rpk finds plugins in $HOME/.local/bin
 * and in every PATH directory, so HOME is the temporary install HOME and
 * PATH loses any directory that holds an rpk plugin, such as the caller's
 * own ~/.local/bin. Only the plugin installed into the temporary HOME is
 * then visible. Every other PATH directory is kept.
 * @param {string} tmpHome - Temporary HOME for the install
 * @param {Object} [baseEnv] - Environment to start from
 * @returns {Object}
 */
function isolatedPluginEnv(tmpHome, baseEnv = process.env) {
  const keep = (baseEnv.PATH || '').split(path.delimiter).filter(dir => dir && !dirHasRpkPlugins(dir))
  return { ...baseEnv, HOME: tmpHome, PATH: keep.join(path.delimiter) }
}

/**
 * Install a single plugin and capture its fresh command subtree.
 * Runs with an isolated HOME and a PATH without plugin directories (see
 * isolatedPluginEnv), so the install never touches the caller's rpk plugin
 * state and the caller's installed plugins never leak in. The temporary
 * HOME is removed afterward, on success and on failure.
 * @param {Object} params
 * @param {string} params.plugin - rpk command name (ai, connect, k8s, check)
 * @param {string} [params.pluginVersion] - Version to pin; defaults to latest
 * @param {string} params.rpkBinPath - rpk binary to run
 * @returns {Object} { node, version, flagSource } - Fresh plugin node, the version
 *   recorded, and where its flags came from ('tree', 'help' or 'none')
 */
function fetchPluginSubtree({ plugin, pluginVersion, rpkBinPath }) {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'rpk-plugin-home-'))
  try {
    return fetchPluginSubtreeInHome({ plugin, pluginVersion, rpkBinPath, tmpHome })
  } finally {
    // The install puts the plugin binary here, which is tens to hundreds
    // of MB, so remove it whether the refresh succeeded or not
    fs.rmSync(tmpHome, { recursive: true, force: true })
  }
}

function fetchPluginSubtreeInHome({ plugin, pluginVersion, rpkBinPath, tmpHome }) {
  const env = isolatedPluginEnv(tmpHome)

  const runInstall = (pinned) => {
    const args = [plugin, 'install']
    const versionFlag = PLUGIN_INSTALL_VERSION_FLAGS[plugin]
    if (pinned && pluginVersion && versionFlag) {
      args.push(versionFlag, pluginVersion)
    }
    console.log(`Installing plugin: rpk ${args.join(' ')}`)
    return spawnSync(rpkBinPath, args, { encoding: 'utf8', env, timeout: 300000 })
  }

  let pinApplied = Boolean(pluginVersion)
  let installResult = runInstall(true)
  if (installResult.status !== 0 && pluginVersion) {
    const output = `${installResult.stderr || ''}${installResult.stdout || ''}`
    // 'unknown flag': this rpk predates the pin flag.
    // 'is not valid': rpk's version validation rejected the pin (its regex
    // caps each segment at two digits, so connect versions like 4.102.0
    // fail). In both cases installing latest is the right recovery: the
    // dispatch fires right after a release, when latest IS the release.
    if (output.includes('unknown flag') || output.includes('is not valid')) {
      console.warn(
        `rpk rejected the version pin for '${plugin}' ` +
        `(${output.trim().split('\n')[0]}); retrying without the pin (installs latest)`
      )
      pinApplied = false
      installResult = runInstall(false)
    }
  }
  if (installResult.status !== 0) {
    throw new Error(
      `Failed to install plugin '${plugin}':\n` +
      `${installResult.stderr || installResult.stdout || 'no output'}`
    )
  }

  const treeResult = spawnSync(rpkBinPath, ['--print-tree'], {
    encoding: 'utf8',
    env,
    timeout: 120000,
    maxBuffer: 50 * 1024 * 1024
  })
  if (treeResult.status !== 0) {
    const stderr = treeResult.stderr || ''
    if (stderr.includes('unknown flag')) {
      throw new Error(
        'This rpk binary does not support --print-tree (requires rpk >= v26.2.0).\n' +
        'Pass --rpk-bin with a newer binary.'
      )
    }
    throw new Error(`Failed to run rpk --print-tree: ${stderr}`)
  }

  const freshTree = JSON.parse(replaceHomeDir(treeResult.stdout, tmpHome))
  const node = (freshTree.commands || []).find(c => c.name === plugin)
  if (!node) {
    throw new Error(`Plugin '${plugin}' not found in rpk command tree after install`)
  }
  if (!pluginInstalled(plugin, node, tmpHome)) {
    throw new Error(
      `Plugin '${plugin}' installed but exposed no commands beyond the ` +
      'install/uninstall/upgrade shim.\n' +
      'The install likely resolved nothing. For pre-GA plugins (no promoted ' +
      'latest version in the manifest), a version pin is required: ' +
      `--plugin-version <version>`
    )
  }
  // A root-only plugin such as rpk check has only its root page, which
  // generateRpkDocs regenerates only when the tree carries the plugin's own
  // from_plugin flags (see detectProtectedPlugins). Without them the pages
  // would stay as they were while the snapshot recorded a refresh.
  if (ROOT_ONLY_PLUGINS.has(plugin) && !pluginTreeHasFlags(node)) {
    throw new Error(
      `Plugin '${plugin}' installed, but this rpk's --print-tree carries none ` +
      `of its flags, so its pages cannot be regenerated.\n` +
      'Pass --rpk-bin with an rpk that includes plugin flags in --print-tree.'
    )
  }

  // Fill in per-command flags: from the tree when rpk and the plugin put
  // them there, otherwise from each command's --help
  const { source: flagSource, enriched } = fillPluginFlags(node, (argPath) => {
    const helpResult = spawnSync(rpkBinPath, [...argPath, '--help'], {
      encoding: 'utf8',
      env,
      timeout: 30000
    })
    return helpResult.status === 0 ? replaceHomeDir(helpResult.stdout, tmpHome) : null
  })
  console.log(flagSource === 'tree'
    ? `  ${plugin}: flags from the command tree`
    : `  ${plugin}: extracted flags for ${enriched} command(s) from --help`)

  // When the pin was applied, record it. When we fell back to latest (or no
  // pin was given), record what the manifest says latest is: that is what
  // actually installed.
  const version = pinApplied ? pluginVersion : fetchLatestPluginVersion(plugin)
  if (!version) {
    console.warn(
      `Could not determine the installed version of '${plugin}'; ` +
      'plugin_versions will not be updated for this run'
    )
  } else if (pluginVersion && version !== pluginVersion) {
    console.warn(
      `Requested ${plugin} ${pluginVersion} but installed latest (${version}) ` +
      'because rpk rejected the version pin'
    )
  }

  return { node, version, flagSource }
}

/**
 * Main handler for rpk docs generation
 *
 * Simplified workflow:
 * 1. Use --ref to specify version (clones from GitHub or uses local source)
 * 2. Build rpk from Go source
 * 3. Parse source to detect Linux-only commands (via build tags)
 * 4. Generate documentation with accurate platform markers
 *
 * @param {Object} options - Generation options
 */
async function handleRpkDocsGeneration(options = {}) {
  const {
    overrides: overridesPath,
    fromSource, // Path to local rpk Go source directory
    fromJson, // Path to existing versioned JSON file to regenerate from
    plugin, // Refresh a single plugin's subtree (requires fromJson)
    resaveSnapshot = false, // With fromJson: rewrite the snapshot's merged tree when overrides changed it
    pluginVersion, // Version to pin for the plugin install (defaults to latest)
    pluginPins = {}, // Per-plugin version pins for full generation (pre-GA plugins)
    rpkBin, // Existing rpk binary to use for the plugin refresh
    ref, // Git ref (branch or tag) to document
    sourceRef, // Alias for ref
    diff: diffVersion,
    updateWhatsNew: whatsNewPath, // Path to what's-new.adoc file to update
    draftMissing = false,
    outputDir,
    cloudSecretDir, // Directory for rpk cloud and rpk security secret commands
    dataDir: customDataDir,
    preserveFrom, // Path to existing docs to preserve cloud conditionals and includes from
    printSummary = false, // Print PR summary to console
    showInfo = false, // Include info-level validation messages
    docsRoot, // Docs checkout to convert docs.redpanda.com URLs against (default: repo root when it holds antora.yml)
    lenders = [], // Other component checkouts read into the same catalog (cross-component xrefs)
    targetBranch, // Docs branch the output is for (detected when omitted)
    checkOutput = false // true, or a report file path: check every generated description
  } = options

  // Normalize ref/sourceRef
  const effectiveRef = ref || sourceRef

  for (const pinnedPlugin of Object.keys(pluginPins)) {
    if (!REFRESHABLE_PLUGINS.includes(pinnedPlugin)) {
      console.warn(
        `Warning: --plugin-pin for unknown plugin '${pinnedPlugin}' ` +
        `(known plugins: ${REFRESHABLE_PLUGINS.join(', ')}); the pin will have no effect`
      )
    }
  }

  const repoRoot = findRepoRoot()
  const dataDir = customDataDir || path.join(repoRoot, 'docs-data')
  const defaultOutputDir = path.join(repoRoot, 'modules', 'reference', 'pages', 'rpk')
  const finalOutputDir = outputDir || defaultOutputDir

  // Partials live relative to outputDir, not repoRoot: for the docs layout
  // (.../modules/reference/pages/rpk) that is .../modules/reference/partials,
  // and for an arbitrary --output-dir it is a partials dir beside the output.
  // derivePartialsDir owns that rule so each consumer does not re-derive it.
  const derivedPartialsDir = outputDir
    ? derivePartialsDir(finalOutputDir)
    : path.join(repoRoot, 'modules', 'reference', 'partials')
  const finalCloudSecretDir = cloudSecretDir || derivedPartialsDir

  // On version branches, main-only plugin docs (rpk ai) are left untouched
  const branchProtectedPlugins = mainOnlyPluginsToProtect(resolveTargetBranch(repoRoot, targetBranch), plugin)
  if (branchProtectedPlugins.length > 0) {
    console.log(`Leaving ${branchProtectedPlugins.map(pl => `rpk ${pl}`).join(', ')} docs untouched: main owns them`)
  }

  // nav.adoc lives at modules/ROOT/nav.adoc relative to the repo root
  const navFile = path.join(repoRoot, 'modules', 'ROOT', 'nav.adoc')

  // Built on first use (only runs that render pages need it) and reused.
  let docsLinkContextPromise
  const docsLinkContext = () => {
    if (!docsLinkContextPromise) docsLinkContextPromise = prepareDocsLinkContext({ docsRoot, lenders, repoRoot })
    return docsLinkContextPromise
  }

  // Determine which version to document
  const version = effectiveRef || 'dev'
  console.log(`\nGenerating rpk documentation for version: ${version}`)

  let tree
  let rpkVersion
  let sourcePath
  // Managed plugins whose install failed this run. Passed to generateRpkDocs
  // as explicit protectedPlugins (merged there with auto-detection) so a
  // failed install never deletes or rewrites that plugin's existing docs.
  let failedPlugins = []
  let installedPlugins = []
  let pluginFlagSources = {}
  // Pins the Linux build's installs actually used (see
  // fetchRpkTreeFromLinuxSource). Native builds install no plugins, so they
  // keep recording the requested pins.
  let appliedPins = null
  // Failed plugins restored from the baseline snapshot, and failed plugins
  // no baseline could restore. Both are listed in the PR summary.
  let carriedPlugins = []
  let droppedPlugins = []

  try {
    // Fast path: regenerate from existing JSON file
    if (fromJson) {
      const jsonPath = path.resolve(fromJson)
      if (!fs.existsSync(jsonPath)) {
        throw new Error(`JSON file not found: ${jsonPath}`)
      }
      console.log(`Loading command tree from ${jsonPath}`)
      const jsonData = JSON.parse(fs.readFileSync(jsonPath, 'utf8'))
      tree = jsonData.raw_tree || jsonData.tree
      // Inherit the Linux-only command list from whichever stored tree
      // carries it: it cannot be re-detected without the rpk source, and
      // both rendering and the re-saved snapshot below depend on it.
      tree = preserveLinuxOnlyCommands(tree, jsonData.tree || jsonData.raw_tree)
      rpkVersion = jsonData.rpk_version || 'local'

      if (!tree) {
        throw new Error('JSON file does not contain a valid command tree')
      }

      console.log(`Loaded tree with rpk version: ${rpkVersion}`)

      // Refresh a single plugin's subtree in the snapshot before rendering.
      // Plugins release on their own cadence, so their commands can change
      // without a new rpk release. Splice the fresh subtree into the full
      // tree and re-render everything: only the plugin's pages actually
      // change, and stale-file cleanup, nav rebuild, and override
      // validation all see a complete tree.
      let pluginVersions = jsonData.plugin_versions || {}
      let refreshFlagSources = jsonData.plugin_flag_sources || {}
      let pluginDiffData = null
      if (plugin) {
        if (!REFRESHABLE_PLUGINS.includes(plugin)) {
          throw new Error(
            `Unknown plugin '${plugin}'. Supported plugins: ${REFRESHABLE_PLUGINS.join(', ')}\n` +
            'Use the rpk command name (for example "ai"), not the manifest slug ("rpai").'
          )
        }

        const oldNode = (tree.commands || []).find(c => c.name === plugin)
        if (!oldNode) {
          console.log(
            `rpk ${rpkVersion} has no '${plugin}' command; nothing to update. ` +
            'This is expected when the plugin only exists in a newer rpk line.'
          )
          return {
            success: true,
            skipped: true,
            reason: `plugin '${plugin}' not present in rpk ${rpkVersion}`,
            rpkVersion
          }
        }

        const rpkBinPath = acquireRpkBinary(rpkVersion, { rpkBin })
        const { node: rawNode, version: resolvedVersion, flagSource } = fetchPluginSubtree({
          plugin,
          pluginVersion,
          rpkBinPath
        })
        refreshFlagSources = { ...refreshFlagSources, [plugin]: flagSource }

        // Reapply platform markers: the fresh subtree comes from a plain
        // --print-tree run, but every command in the snapshot's tree carries
        // a platforms field. Reuse the snapshot's recorded Linux-only list.
        const linuxOnly = new Set(tree.linux_only_commands || [])
        const freshNode = addPlatformMarkersFromSource(
          { commands: [rawNode] },
          linuxOnly
        ).commands[0]

        // Plugin-scoped diff for the PR summary: compare only the plugin's
        // subtree, old snapshot state vs fresh install
        pluginDiffData = generateRpkDiff(
          { ...tree, commands: [oldNode] },
          { ...tree, commands: [freshNode] },
          {
            oldVersion: pluginVersions[plugin] || 'previous snapshot',
            newVersion: resolvedVersion || 'latest'
          }
        )
        printDiffReport(pluginDiffData)

        tree = splicePluginNode(tree, plugin, freshNode)
        if (resolvedVersion) {
          pluginVersions = { ...pluginVersions, [plugin]: resolvedVersion }
        }
        console.log(
          `Spliced fresh '${plugin}' subtree` +
          (resolvedVersion ? ` (version ${resolvedVersion})` : '') +
          ` into snapshot for rpk ${rpkVersion}`
        )

        // Stamp new plugin commands and flags with the plugin's own version
        // so pages render "This command was introduced in <plugin> version X".
        // Runs before the overrides load below, so the stamps apply to this
        // run's rendering, not just the next one.
        if (resolvedVersion) {
          updateOverridesWithIntroducedVersions(
            pluginDiffData,
            overridesPath || path.join(dataDir, 'rpk-overrides.json'),
            resolvedVersion,
            { [plugin]: resolvedVersion },
            {
              attributablePlugins: isPluginStampAttributable(
                plugin, (jsonData.plugin_versions || {})[plugin], resolvedVersion
              ) ? [plugin] : []
            }
          )
        }

        if (diffVersion) {
          console.warn('Note: --diff is ignored in --plugin mode (the summary uses a plugin-scoped diff)')
        }

        // Plugin releases land in What's new too when requested: their
        // changes never arrive through a Redpanda release diff. Entries
        // render without xrefs because plugin subtrees may render as
        // partials with no linkable pages.
        if (whatsNewPath) {
          if (WHATS_NEW_EXCLUDED_SUBTREES.includes(`rpk ${plugin}`)) {
            console.log(`Skipping What's new for rpk ${plugin}: its documentation home covers CLI changes in its own release notes`)
          } else {
            const label = resolvedVersion
              ? `${plugin} plugin ${resolvedVersion}`
              : `${plugin} plugin`
            updateWhatsNewFile(pluginDiffData, whatsNewPath, label, { xrefs: false, sectionHeading: '== rpk plugins' })
          }
        }
      }

      // Skip to documentation generation (after the source building steps)
      // Load and validate overrides
      const defaultOverridesPath = path.join(dataDir, 'rpk-overrides.json')
      const effectiveOverridesPath = overridesPath || defaultOverridesPath

      // Stamp new commands and flags with introducedInVersion BEFORE the
      // overrides load so this run's pages render the labels. Without this,
      // a --from-json --diff run emits unlabeled pages and the labels only
      // appear on the next regeneration (the from-source path stamps before
      // rendering already).
      if (diffVersion && !plugin) {
        const oldDataForStamp = loadVersionedJson(diffVersion, dataDir)
        if (oldDataForStamp) {
          const stampDiff = generateRpkDiff(oldDataForStamp.raw_tree || oldDataForStamp.tree, tree, {
            oldVersion: diffVersion,
            newVersion: rpkVersion,
            oldDeprecatedCommands: oldDataForStamp.deprecated_commands || {},
            newDeprecatedCommands: jsonData.deprecated_commands || {}
          })
          if (stampDiff.details.newCommands.length > 0 || stampDiff.details.newFlags.length > 0) {
            updateOverridesWithIntroducedVersions(stampDiff, effectiveOverridesPath, rpkVersion, pluginVersions, {
              attributablePlugins: attributablePluginSet(oldDataForStamp.plugin_versions, pluginVersions)
            })
          }
        }
      }

      const { overrides: overridesData, validation: overrideValidation } = loadOverrides(effectiveOverridesPath, tree, { strict: false }) || {}

      if (overridesData) {
        console.log(`Loaded overrides from ${effectiveOverridesPath}`)
      }

      // Persist the merged snapshot so the refreshed plugin subtree and its
      // recorded version become the new baseline (mirrors the from-source
      // path's augmentedData structure)
      if (plugin) {
        // The Linux-only list can't be re-detected during a plugin refresh
        // (it comes from Go build-tag scanning of the rpk source), so make
        // sure the saved snapshot's trees still carry it before persisting.
        tree = preserveLinuxOnlyCommands(tree, jsonData.raw_tree || jsonData.tree)
        let enhancedTree = tree
        if (overridesData) {
          const resolvedOverrides = resolveReferences(overridesData, overridesData)
          enhancedTree = applyOverridesToTree(tree, resolvedOverrides, '')
        }
        jsonData.raw_tree = tree
        jsonData.tree = enhancedTree
        jsonData.plugin_versions = pluginVersions
        jsonData.plugin_flag_sources = refreshFlagSources
        // Keep the baseline generated_at. A plugin refresh changes only its
        // own subtree and plugin_versions entry; stamping a new time on the
        // shared top-level line would make every parallel plugin PR conflict.
        saveVersionedJson(jsonData, rpkVersion, dataDir)
      }

      // An overrides-only re-render changes no command, so the plugin branch
      // above never runs and the snapshot's merged `tree` keeps the old
      // override text. Everything that reads the snapshot (the published
      // attachment, the docs MCP server) then serves stale descriptions.
      // Rewrite only `tree`, in place, and only when it differs.
      if (resaveSnapshot && !plugin) {
        if (!jsonData.raw_tree) {
          console.log('Snapshot has no raw_tree: leaving its tree as is')
        } else {
          const enhancedTree = overridesData
            ? applyOverridesToTree(tree, resolveReferences(overridesData, overridesData), '')
            : tree
          if (JSON.stringify(enhancedTree) === JSON.stringify(jsonData.tree)) {
            console.log('Snapshot tree unchanged')
          } else {
            jsonData.tree = enhancedTree
            jsonData.generated_at = new Date().toISOString()
            fs.writeFileSync(jsonPath, JSON.stringify(jsonData, null, 2), 'utf8')
            console.log(`Rewrote the snapshot tree in ${jsonPath}`)
          }
        }
      }

      // Generate AsciiDoc documentation
      console.log(`\nGenerating AsciiDoc files to ${finalOutputDir}...`)

      const result = await generateRpkDocs({
        tree,
        overrides: overridesData,
        outputDir: finalOutputDir,
        cloudSecretDir: finalCloudSecretDir,
        envPartialDir: derivedPartialsDir,
        rpkVersion,
        pluginVersions,
        draftMissing,
        preservationsDir: preserveFrom,
        navFile,
        protectedPlugins: [...failedPlugins, ...branchProtectedPlugins],
        docsLinkContext: await docsLinkContext()
      })
      reportDocsLinks(result.docsLinks, finalOutputDir, await docsLinkContext())

      console.log(`\nGeneration complete!`)
      console.log(`  - Commands documented: ${result.commandCount}`)
      console.log(`  - Files generated: ${result.filesGenerated}`)
      if (result.filesDeleted > 0) {
        console.log(`  - Stale files deleted: ${result.filesDeleted}`)
      }
      if (result.navUpdated) {
        console.log(`  - Nav entries updated: ${result.navEntriesGenerated}`)
      }
      console.log(`  - Output directory: ${finalOutputDir}`)

      // Run validation on generated output
      const validationResult = runValidation(finalOutputDir, {
        showInfo,
        docsLinks: result.docsLinks ? { result: result.docsLinks, context: await docsLinkContext() } : null
      })

      const outputCheck = checkOutput
        ? runOutputCheck(tree, overridesData, typeof checkOutput === 'string' ? checkOutput : null, { pageDirs: outputCheckPageDirs(finalOutputDir, finalCloudSecretDir) })
        : null

      // Generate diff if requested (rpk-version diff; not used in --plugin
      // mode, which produces its own plugin-scoped diff)
      let diffData = null
      if (diffVersion && !plugin) {
        const oldData = loadVersionedJson(diffVersion, dataDir)
        if (oldData) {
          // Use raw_tree for diffing (falls back to tree for backward compatibility)
          const oldTree = oldData.raw_tree || oldData.tree
          diffData = dropExcludedFromDiff(generateRpkDiff(oldTree, tree, {
            oldVersion: diffVersion,
            newVersion: rpkVersion,
            oldDeprecatedCommands: oldData.deprecated_commands || {},
            newDeprecatedCommands: jsonData.deprecated_commands || {}
          }), overridesData)

          // Save diff
          const diffFileName = `rpk-diff-${diffVersion}_to_${rpkVersion}.json`
          const diffPath = path.join(dataDir, diffFileName)
          fs.writeFileSync(diffPath, JSON.stringify(diffData, null, 2), 'utf8')
          console.log(`Saved diff to ${diffPath}`)

          // Print diff report
          printDiffReport(diffData)

          // Update what's-new file if requested
          if (whatsNewPath) {
            updateWhatsNewFile(filterDiffForWhatsNew(diffData, FULL_REGEN_WHATS_NEW_EXCLUDED_SUBTREES, overridesData), whatsNewPath, rpkVersion, { linkable: makeLinkablePredicate(overridesData), hasSubcommands: makeSubcommandPredicate(tree) })
          }
        } else {
          console.warn(`Warning: Could not load previous version ${diffVersion} for diff`)
        }
      }

      // Generate PR summary
      const prSummary = generatePRSummary({
        rpkVersion,
        plugin,
        pluginVersion: plugin ? pluginVersions[plugin] : undefined,
        commandCount: result.commandCount,
        filesGenerated: result.filesGenerated,
        filesSkipped: result.filesSkipped,
        diffData: plugin ? pluginDiffData : diffData,
        validationResult,
        overrideValidation,
        descriptionCoverage: computeDescriptionCoverage(tree, overridesData),
        helpTextTypos: findHelpTextTypos(tree).filter(t => !plugin || t.command === `rpk ${plugin}` || t.command.startsWith(`rpk ${plugin} `)),
        outputDir: finalOutputDir
      })

      // Print PR summary if requested or if there are issues
      if (printSummary || validationResult.summary.totalErrors > 0) {
        console.log('\n' + '='.repeat(60))
        console.log('PR SUMMARY (for GitHub Actions)')
        console.log('='.repeat(60))
        console.log(prSummary)
        console.log('='.repeat(60) + '\n')
      }

      return {
        success: true,
        commandCount: result.commandCount,
        filesGenerated: result.filesGenerated,
        filesSkipped: result.filesSkipped,
        outputDir: finalOutputDir,
        rpkVersion,
        plugin,
        pluginVersion: plugin ? pluginVersions[plugin] : undefined,
        diffData: plugin ? pluginDiffData : diffData,
        validationResult,
        outputCheck,
        prSummary
      }
    }

    if (plugin) {
      throw new Error(
        '--plugin requires --from-json <snapshot>.\n' +
        'A plugin refresh splices the fresh subtree into an existing committed snapshot.'
      )
    }

    // Step 1: Get source code
    if (effectiveRef) {
      // Clone/checkout from ref
      if (fromSource) {
        // Use provided local path, checkout the ref
        sourcePath = prepareSourceFromRef(effectiveRef, fromSource)
      } else {
        // Sparse clone from GitHub
        console.log(`Cloning redpanda source at ref: ${effectiveRef}`)
        sourcePath = prepareSourceFromRef(effectiveRef, null)
      }
    } else if (fromSource) {
      // Use local source without checkout
      sourcePath = path.resolve(fromSource)
      if (!fs.existsSync(path.join(sourcePath, 'cmd', 'rpk', 'main.go'))) {
        throw new Error(
          `Invalid source path: ${sourcePath}\n` +
          'Expected to find cmd/rpk/main.go. Point to src/go/rpk directory.'
        )
      }
    } else {
      // Auto-detect local source
      const localSource = findLocalSource()
      if (localSource) {
        console.log(`Auto-detected local source: ${localSource}`)
        sourcePath = localSource
      }
    }

    // Require source
    if (!sourcePath) {
      throw new Error(
        'No source specified.\n\n' +
        'USAGE: npx doc-tools generate rpk-docs --ref <version>\n\n' +
        'Examples:\n' +
        '  --ref dev         Document latest development branch\n' +
        '  --ref v26.2.0     Document specific release\n' +
        '  --ref main        Document main branch\n\n' +
        'Requirements:\n' +
        '  - Git for cloning source\n' +
        '  - Go (optional) for building rpk natively'
      )
    }

    rpkVersion = effectiveRef || 'local'

    // Step 2: Detect Linux-only commands
    // Static detection (build-constraint analysis) works on any platform,
    // including Linux CI runners. Dynamic detection (comparing Linux vs
    // Darwin builds) supplements it below when the host can run both.
    console.log('\nAnalyzing source for Linux-only commands...')
    let linuxOnlyCommands = detectLinuxOnlyFromSource(sourcePath)
    if (linuxOnlyCommands.size > 0) {
      console.log(`Static detection found ${linuxOnlyCommands.size} Linux-only command path(s):`)
      for (const cmd of [...linuxOnlyCommands].sort()) {
        console.log(`  - ${cmd}`)
      }
    }

    // Step 3: Build rpk and get command tree
    // Use Docker if available (for running rpk plugins in Linux)
    // Otherwise build natively with Go
    const dockerCheck = spawnSync('docker', ['--version'], { encoding: 'utf8', timeout: 5000 })
    const goCheck = spawnSync('go', ['version'], { encoding: 'utf8', timeout: 5000 })
    const canBuildNative = goCheck.status === 0
    const canBuildLinux = dockerCheck.status === 0

    // Dynamic detection: if we can build on both platforms, compare the trees.
    // Only possible on non-Linux hosts: a Linux runner can cross-compile a
    // darwin rpk but cannot execute it to get its command tree, so Linux CI
    // relies on the static detection above.
    // RPK_DOCS_SKIP_DYNAMIC_DETECTION=1 forces the static-only path (useful
    // for testing what a Linux CI runner would produce).
    const skipDynamicDetection = ['1', 'true'].includes(
      String(process.env.RPK_DOCS_SKIP_DYNAMIC_DETECTION || '').toLowerCase()
    )
    if (skipDynamicDetection) {
      console.log('\nDynamic platform detection disabled via RPK_DOCS_SKIP_DYNAMIC_DETECTION')
    }
    if (canBuildLinux && canBuildNative && os.platform() !== 'linux' && !skipDynamicDetection) {
      console.log('\nBuilding rpk on both Linux and Darwin for dynamic platform detection...')

      try {
        // Build on Linux (in container) - has all commands
        console.log('Building rpk in Linux container...')
        const { tree: linuxTree, failedPlugins: linuxFailedPlugins, installedPlugins: linuxInstalledPlugins, pluginFlagSources: linuxFlagSources, appliedPins: linuxAppliedPins } = fetchRpkTreeFromLinuxSource(sourcePath, pluginPins)

        // Build natively (on Darwin) for comparison. The Linux tree is
        // authoritative, so a comparison-build failure (for example, local
        // Go older than go.mod requires) only skips dynamic platform
        // detection - it must not discard the Linux tree.
        let darwinTree = null
        try {
          console.log('Building rpk natively for comparison...')
          darwinTree = fetchRpkTreeFromSource(sourcePath)
        } catch (nativeErr) {
          console.warn(`⚠ Native comparison build failed: ${nativeErr.message}`)
          console.log('Skipping dynamic platform detection; using source scanning only.')
        }

        if (darwinTree) {
          // Compare trees to find Linux-only commands
          const dynamicLinuxOnly = detectLinuxOnlyByComparison(linuxTree, darwinTree)
          if (dynamicLinuxOnly.size > 0) {
            console.log(`Dynamic detection found ${dynamicLinuxOnly.size} Linux-only command(s):`)
            for (const cmd of dynamicLinuxOnly) {
              console.log(`  - ${cmd}`)
              linuxOnlyCommands.add(cmd)
            }
          }
        }

        // Use the Linux tree (has all commands)
        tree = linuxTree
        failedPlugins = linuxFailedPlugins
        installedPlugins = linuxInstalledPlugins || []
        pluginFlagSources = linuxFlagSources || {}
        appliedPins = linuxAppliedPins || null
      } catch (dockerErr) {
        // Docker build failed - fall back to native build
        console.warn(`\n⚠ Docker build failed: ${dockerErr.message}`)
        console.log('Falling back to native Go build...')
        console.log('Note: Linux-only commands will be detected via source scanning only.\n')
        tree = fetchRpkTreeFromSource(sourcePath)
      }
    } else if (canBuildLinux) {
      console.log('\nBuilding rpk in Linux container...')
      try {
        ({ tree, failedPlugins, installedPlugins = [], pluginFlagSources = {}, appliedPins = null } = fetchRpkTreeFromLinuxSource(sourcePath, pluginPins))
      } catch (dockerErr) {
        if (canBuildNative) {
          console.warn(`\n⚠ Docker build failed: ${dockerErr.message}`)
          console.log('Falling back to native Go build...\n')
          tree = fetchRpkTreeFromSource(sourcePath)
        } else {
          throw dockerErr
        }
      }
    } else if (canBuildNative) {
      console.log('\nBuilding rpk natively with Go...')
      tree = fetchRpkTreeFromSource(sourcePath)
    } else {
      throw new Error(
        'Neither Docker nor Go available to build rpk.\n' +
        'Install Docker or Go to continue.'
      )
    }

    // Tripwire: an empty combined detection result while the source tree
    // demonstrably contains Linux-gated files means the scan is broken and
    // Linux-only pages are about to be published as cross-platform
    // (see redpanda-data/docs#1831).
    warnIfDetectionLooksBroken(sourcePath, linuxOnlyCommands)

    // Step 4: Add platform markers based on detection
    // This includes both source scanning results and static fallback lists
    tree = addPlatformMarkersFromSource(tree, linuxOnlyCommands)

    console.log(`\nrpk version: ${rpkVersion}`)
    console.log(`Total commands in tree: ${countCommands(tree)}`)

    // Detect plugins from tree
    const plugins = detectPlugins(tree)
    console.log(`Detected plugins: ${plugins.join(', ') || 'none'}`)

    // A failed plugin install leaves only rpk's shim in the tree. Restore the
    // plugin's subtree and recorded version from a baseline snapshot (this
    // version's existing snapshot, else the diff base when that snapshot is
    // missing or lacks the plugin) so the saved snapshot does not silently
    // lose every command of that plugin.
    const baselineSnapshots = failedPlugins.length > 0
      ? [loadVersionedJson(rpkVersion, dataDir), diffVersion ? loadVersionedJson(diffVersion, dataDir) : null]
      : []
    const carry = carryForwardFailedPlugins(tree, baselineSnapshots, failedPlugins)
    tree = carry.tree
    carriedPlugins = carry.carried
    droppedPlugins = carry.dropped
    for (const { plugin: carriedPlugin } of carriedPlugins) {
      console.warn(`⚠ ${carriedPlugin} failed to install; kept its commands from the baseline snapshot`)
    }
    for (const droppedPlugin of droppedPlugins) {
      console.warn(`⚠ ${droppedPlugin} failed to install and no baseline snapshot has its commands; they are missing from this snapshot`)
    }

    const pluginVersions = recordPluginVersions(tree, {
      pluginPins: appliedPins || pluginPins,
      installedPlugins,
      // Carried plugins did not install this run, so the manifest's latest
      // says nothing about them: their version comes from the baseline below
      fetchLatest: (name) => carriedPlugins.some(c => c.plugin === name) ? null : fetchLatestPluginVersion(name)
    })
    for (const { plugin: carriedPlugin, version, flagSource } of carriedPlugins) {
      if (version) pluginVersions[carriedPlugin] = version
      if (flagSource) pluginFlagSources[carriedPlugin] = flagSource
    }
    pluginFlagSources = pluginFlagSourcesFromTree(tree, pluginFlagSources)
    if (Object.keys(pluginVersions).length > 0) {
      console.log(`Plugin versions: ${JSON.stringify(pluginVersions)}`)
    }

    // Step 5: Scan source for deprecated/hidden commands
    let deprecatedCommands = {}
    if (sourcePath && fs.existsSync(sourcePath)) {
      console.log('\nScanning source for deprecated/hidden commands...')
      const { scanDeprecatedCommands } = require('./scan-deprecated-commands.js')

      try {
        deprecatedCommands = scanDeprecatedCommands(sourcePath)
        if (Object.keys(deprecatedCommands).length > 0) {
          console.log(`Found ${Object.keys(deprecatedCommands).length} deprecated/hidden command(s)`)
        }
      } catch (err) {
        console.warn(`Warning: Failed to scan for deprecated commands: ${err.message}`)
      }
    }

    // Load and validate overrides
    const defaultOverridesPath = path.join(dataDir, 'rpk-overrides.json')
    const effectiveOverridesPath = overridesPath || defaultOverridesPath

    // Annotate deprecated commands that are still visible in the tree so
    // their pages render deprecation banners without manual curation. Runs
    // before the overrides load so the annotations apply to this run.
    mergeVisibleDeprecationsIntoOverrides(deprecatedCommands, tree, effectiveOverridesPath)

    const { overrides: overridesData, validation: overrideValidation } = loadOverrides(effectiveOverridesPath, tree, { strict: false }) || {}

    if (overridesData) {
      console.log(`Loaded overrides from ${effectiveOverridesPath}`)
    }

    // Create enhanced tree with overrides applied (for canonical JSON)
    let enhancedTree = tree
    if (overridesData) {
      const resolvedOverrides = resolveReferences(overridesData, overridesData)
      enhancedTree = applyOverridesToTree(tree, resolvedOverrides, '')
      console.log('Applied overrides to command tree for versioned JSON')
    }

    // Build augmented data structure with enhanced tree
    const augmentedData = {
      rpk_version: rpkVersion,
      plugin_versions: pluginVersions,
      // Where each plugin's flags came from: 'tree' when rpk's --print-tree
      // carried them, 'help' when they were parsed from --help output
      plugin_flag_sources: pluginFlagSources,
      generated_at: new Date().toISOString(),
      tree: enhancedTree,
      // Also include raw tree for diffing purposes (used by diff generation)
      raw_tree: tree,
      // Deprecated commands metadata (from source code scanning)
      deprecated_commands: deprecatedCommands
    }

    // Save versioned JSON
    saveVersionedJson(augmentedData, rpkVersion, dataDir)

    // Generate diff if requested or if previous version exists
    let diffData = null
    if (diffVersion) {
      const oldData = loadVersionedJson(diffVersion, dataDir)
      if (oldData) {
        // Use raw_tree for diffing (falls back to tree for backward compatibility)
        const oldTree = oldData.raw_tree || oldData.tree
        diffData = dropExcludedFromDiff(generateRpkDiff(oldTree, tree, {
          oldVersion: diffVersion,
          newVersion: rpkVersion,
          oldDeprecatedCommands: oldData.deprecated_commands || {},
          newDeprecatedCommands: deprecatedCommands
        }), overridesData)

        // Save diff
        const diffFileName = `rpk-diff-${diffVersion}_to_${rpkVersion}.json`
        const diffPath = path.join(dataDir, diffFileName)
        fs.writeFileSync(diffPath, JSON.stringify(diffData, null, 2), 'utf8')
        console.log(`Saved diff to ${diffPath}`)

        // Print diff report
        printDiffReport(diffData)

        // Update overrides with introducedInVersion for new commands. Plugin
        // commands get the plugin's own version (plugins release on their own
        // cadence, so the rpk version would be wrong and the page note would
        // render "introduced in <plugin> version <rpk version>").
        if ((diffData.details.newCommands.length > 0 || diffData.details.newFlags.length > 0) && effectiveOverridesPath) {
          updateOverridesWithIntroducedVersions(diffData, effectiveOverridesPath, rpkVersion, pluginVersions, {
            attributablePlugins: attributablePluginSet(oldData.plugin_versions, pluginVersions)
          })
        }

        // Update what's-new file if requested
        if (whatsNewPath) {
          updateWhatsNewFile(filterDiffForWhatsNew(diffData, FULL_REGEN_WHATS_NEW_EXCLUDED_SUBTREES, overridesData), whatsNewPath, rpkVersion, { linkable: makeLinkablePredicate(overridesData), hasSubcommands: makeSubcommandPredicate(tree) })
        }
      } else {
        console.warn(`Warning: Could not load previous version ${diffVersion} for diff`)
      }
    }

    // Generate AsciiDoc documentation
    console.log(`\nGenerating AsciiDoc files to ${finalOutputDir}...`)

    const result = await generateRpkDocs({
      tree,
      overrides: overridesData,
      outputDir: finalOutputDir,
      cloudSecretDir: finalCloudSecretDir,
      envPartialDir: derivedPartialsDir,
      rpkVersion,
      pluginVersions,
      draftMissing,
      preservationsDir: preserveFrom,
      navFile,
      protectedPlugins: [...failedPlugins, ...branchProtectedPlugins],
      docsLinkContext: await docsLinkContext()
    })
    reportDocsLinks(result.docsLinks, finalOutputDir, await docsLinkContext())

    console.log(`\nGeneration complete!`)
    console.log(`  - Commands documented: ${result.commandCount}`)
    console.log(`  - Files generated: ${result.filesGenerated}`)
    if (result.filesDeleted > 0) {
      console.log(`  - Stale files deleted: ${result.filesDeleted}`)
    }
    if (result.navUpdated) {
      console.log(`  - Nav entries updated: ${result.navEntriesGenerated}`)
    }
    console.log(`  - Output directory: ${finalOutputDir}`)

    // Run validation on generated output
    const validationResult = runValidation(finalOutputDir, {
      showInfo,
      docsLinks: result.docsLinks ? { result: result.docsLinks, context: await docsLinkContext() } : null
    })

    const outputCheck = checkOutput
      ? runOutputCheck(tree, overridesData, typeof checkOutput === 'string' ? checkOutput : null, { pageDirs: outputCheckPageDirs(finalOutputDir, finalCloudSecretDir) })
      : null

    // Generate PR summary
    const prSummary = generatePRSummary({
      rpkVersion,
      overrideValidation,
      commandCount: result.commandCount,
      filesGenerated: result.filesGenerated,
      filesSkipped: result.filesSkipped,
      diffData,
      validationResult,
      descriptionCoverage: computeDescriptionCoverage(tree, overridesData),
      helpTextTypos: findHelpTextTypos(tree),
      outputDir: finalOutputDir,
      carriedPlugins,
      droppedPlugins
    })

    // Print PR summary if requested or if there are issues
    if (printSummary || validationResult.summary.totalErrors > 0) {
      console.log('\n' + '='.repeat(60))
      console.log('PR SUMMARY (for GitHub Actions)')
      console.log('='.repeat(60))
      console.log(prSummary)
      console.log('='.repeat(60) + '\n')
    }

    return {
      success: true,
      rpkVersion,
      pluginVersions,
      commandCount: result.commandCount,
      filesGenerated: result.filesGenerated,
      filesSkipped: result.filesSkipped,
      outputDir: finalOutputDir,
      dataDir,
      diffData,
      sourcePath,
      validationResult,
      outputCheck,
      prSummary
    }
  } catch (err) {
    console.error(`Error: ${err.message}`)
    throw err
  }
}

/**
 * Generate a markdown summary for GitHub PR descriptions
 * Includes generation stats, validation results, and diff summary
 * @param {Object} options - Summary options
 * @returns {string} Markdown formatted summary
 */
/**
 * The directories of generated rpk pages the output check renders: the
 * reference pages, and the rpk-* subdirectories of the cloud partials
 * directory (the rest of that directory is other generators' content).
 */
function outputCheckPageDirs(outputDir, cloudSecretDir) {
  const dirs = [outputDir]
  if (cloudSecretDir && cloudSecretDir !== outputDir && fs.existsSync(cloudSecretDir)) {
    for (const entry of fs.readdirSync(cloudSecretDir, { withFileTypes: true })) {
      if (entry.isDirectory() && entry.name.startsWith('rpk-')) dirs.push(path.join(cloudSecretDir, entry.name))
    }
  }
  return dirs
}

/**
 * Find description overrides that replace substantially longer source help.
 * Curation is legitimate, but silent replacement is how stale or wrong
 * content survives regeneration, so every regen PR lists what is hidden.
 * @param {Object} tree - Raw command tree
 * @param {Object} overridesData - Parsed overrides
 * @returns {Array<{commandPath: string, overrideChars: number, sourceChars: number}>}
 */
function computeDescriptionCoverage(tree, overridesData) {
  if (!tree || !overridesData?.commands) return []
  const commandMap = flattenToMap(tree)
  const results = []
  for (const [cmdPath, override] of Object.entries(overridesData.commands)) {
    if (typeof override?.description !== 'string') continue
    const cmd = commandMap.get(cmdPath)
    if (!cmd || typeof cmd.description !== 'string') continue
    const sourceChars = cmd.description.trim().length
    // appendToDescription content still reaches the page, so count it
    const appended = typeof override.appendToDescription === 'string' ? override.appendToDescription.trim().length : 0
    const overrideChars = override.description.trim().length + appended
    if (sourceChars - overrideChars > 500) {
      results.push({ commandPath: cmdPath, overrideChars, sourceChars })
    }
  }
  return results.sort((a, b) => (b.sourceChars - b.overrideChars) - (a.sourceChars - a.overrideChars))
}

function generatePRSummary(options) {
  const {
    rpkVersion,
    plugin,
    pluginVersion,
    commandCount,
    filesGenerated,
    filesSkipped = 0,
    diffData,
    validationResult,
    overrideValidation,
    descriptionCoverage,
    helpTextTypos,
    outputDir,
    carriedPlugins = [],
    droppedPlugins = []
  } = options

  const lines = []

  // Header
  if (plugin) {
    lines.push(`## rpk ${plugin} Plugin Documentation Update`)
    lines.push('')
    if (pluginVersion) {
      lines.push(`**Plugin version:** ${pluginVersion}`)
    }
    lines.push(`**Base rpk snapshot:** ${rpkVersion}`)
    lines.push('')
    lines.push(
      `The \`rpk ${plugin}\` subtree was refreshed in the snapshot, then the ` +
      'full rpk reference was re-rendered from it as a converge. Pages outside ' +
      `\`rpk ${plugin}\` can carry template-level or consistency updates, and ` +
      'stale generated files are cleaned up, so the change list may be wider ' +
      'than the plugin itself.'
    )
    lines.push('')
  } else {
    lines.push('## rpk Documentation Generation Summary')
    lines.push('')

    // Version info
    lines.push(`**Version:** ${rpkVersion}`)
    lines.push('')
  }

  // Failed plugin installs come first: they change what the snapshot holds
  if (carriedPlugins.length > 0 || droppedPlugins.length > 0) {
    lines.push('### Plugin install failures')
    lines.push('')
    lines.push('> [!WARNING]')
    lines.push('> These plugins failed to install in this run, so their commands were not read from this build.')
    lines.push('')
    for (const { plugin: name, version } of carriedPlugins) {
      lines.push(`- \`rpk ${name}\`: kept the commands${version ? ` and version (${version})` : ''} from the baseline snapshot. Its pages were not regenerated.`)
    }
    for (const name of droppedPlugins) {
      lines.push(`- \`rpk ${name}\`: no baseline snapshot has its commands, so they are missing from this snapshot. Its pages were not regenerated.`)
    }
    lines.push('')
    lines.push('Rerun the generation after the plugin install works again.')
    lines.push('')
  }

  // Generation stats
  lines.push('### Generation Statistics')
  lines.push('')
  lines.push(`| Metric | Count |`)
  lines.push(`|--------|-------|`)
  lines.push(`| Commands documented | ${commandCount} |`)
  lines.push(`| Files generated | ${filesGenerated} |`)
  if (filesSkipped > 0) {
    lines.push(`| Files skipped (excluded) | ${filesSkipped} |`)
  }
  lines.push('')

  // Diff summary (if available)
  if (diffData && diffData.summary) {
    lines.push('### Changes from Previous Version')
    lines.push('')

    const {
      newCommands,
      removedCommands,
      newFlags,
      removedFlags,
      changedDefaults = 0,
      changedFlagTypes = 0,
      changedFlagRequirements = 0,
      changedFlagDescriptions = 0,
      descriptionChanges = 0,
      newlyDeprecatedCommands = 0
    } = diffData.summary

    const totalChanges = newCommands + removedCommands + newFlags + removedFlags +
      changedDefaults + changedFlagTypes + changedFlagRequirements +
      changedFlagDescriptions + descriptionChanges + newlyDeprecatedCommands

    if (totalChanges === 0) {
      lines.push('No command, flag, or default changes detected.')
    } else {
      lines.push(`| Change Type | Count |`)
      lines.push(`|-------------|-------|`)
      if (newCommands > 0) lines.push(`| New commands | ${newCommands} |`)
      if (newlyDeprecatedCommands > 0) lines.push(`| Deprecated commands | ${newlyDeprecatedCommands} |`)
      if (removedCommands > 0) lines.push(`| Removed commands | ${removedCommands} |`)
      if (newFlags > 0) lines.push(`| New flags | ${newFlags} |`)
      if (removedFlags > 0) lines.push(`| Removed flags | ${removedFlags} |`)
      if (changedDefaults > 0) lines.push(`| Changed flag defaults | ${changedDefaults} |`)
      if (changedFlagTypes > 0) lines.push(`| Changed flag types | ${changedFlagTypes} |`)
      if (changedFlagRequirements > 0) lines.push(`| Changed flag requirements | ${changedFlagRequirements} |`)
      if (changedFlagDescriptions > 0) lines.push(`| Changed flag descriptions | ${changedFlagDescriptions} |`)
      if (descriptionChanges > 0) lines.push(`| Changed command descriptions | ${descriptionChanges} |`)
      if (diffData.summary?.flagDataBackfilled > 0) lines.push(`| Flag docs backfilled (not new flags) | ${diffData.summary.flagDataBackfilled} commands |`)
    }
    lines.push('')

    // Collapsible list helper: itemized up to a cap, with an overflow note
    const pushDetailsList = (title, items, renderItem) => {
      if (!items || items.length === 0) return
      lines.push('<details>')
      lines.push(`<summary>${title}</summary>`)
      lines.push('')
      for (const item of items.slice(0, 30)) {
        lines.push(renderItem(item))
      }
      if (items.length > 30) {
        lines.push(`- ... and ${items.length - 30} more (see the diff JSON in docs-data/)`)
      }
      lines.push('')
      lines.push('</details>')
      lines.push('')
    }

    const formatValue = (value) => {
      if (value === undefined) return 'unset'
      if (value === null) return 'null'
      if (typeof value === 'object') return JSON.stringify(value)
      return String(value)
    }

    pushDetailsList('New Commands', diffData.details?.newCommands,
      cmd => `- \`${cmd.path}\``)
    pushDetailsList('Deprecated Commands', diffData.details?.newlyDeprecatedCommands,
      cmd => `- \`${cmd.path}\`${cmd.message ? ` — ${cmd.message}` : ''}${cmd.hidden ? ' _(hidden from help output)_' : ''}`)
    pushDetailsList('Removed Commands', diffData.details?.removedCommands,
      cmd => `- \`${cmd.path}\``)
    pushDetailsList('New Flags', diffData.details?.newFlags,
      flag => `- \`${flag.commandPath}\`: \`--${flag.flagName}\` (${flag.type})`)
    pushDetailsList('Removed Flags', diffData.details?.removedFlags,
      flag => `- \`${flag.commandPath}\`: \`--${flag.flagName}\``)
    pushDetailsList('Changed Flag Defaults', diffData.details?.changedDefaults,
      change => `- \`${change.commandPath}\`: \`--${change.flagName}\` default \`${formatValue(change.oldDefault)}\` → \`${formatValue(change.newDefault)}\``)
    pushDetailsList('Changed Flag Types', diffData.details?.changedFlagTypes,
      change => `- \`${change.commandPath}\`: \`--${change.flagName}\` type \`${change.oldType}\` → \`${change.newType}\``)
    pushDetailsList('Changed Flag Requirements', diffData.details?.changedFlagRequirements,
      change => `- \`${change.commandPath}\`: \`--${change.flagName}\` required \`${change.oldRequired}\` → \`${change.newRequired}\``)
    pushDetailsList('Changed Command Descriptions', diffData.details?.descriptionChanges,
      change => `- \`${change.path}\``)
  }

  // Override validation: entries that apply nothing (unknown commands or
  // flags), freeze help text that upstream already fixed, or repeat help
  // text on the same page. Surface them where they become actionable.
  if (overrideValidation && overrideValidation.errors && overrideValidation.errors.length > 0) {
    const errs = overrideValidation.errors
    const MAX_LISTED = 40
    lines.push('### Override Validation')
    lines.push('')
    lines.push(`⚠ ${errs.length} override entr${errs.length === 1 ? 'y needs' : 'ies need'} fixing or deleting in rpk-overrides.json:`)
    lines.push('')
    for (const err of errs.slice(0, MAX_LISTED)) {
      if (typeof err === 'string') {
        lines.push(`- ${err}`)
      } else {
        const where = err.context ? `\`${err.context}\`: ` : ''
        lines.push(`- ${where}${(err.message || JSON.stringify(err)).split('\n')[0]}`)
      }
    }
    if (errs.length > MAX_LISTED) {
      lines.push(`- ... and ${errs.length - MAX_LISTED} more`)
    }
    lines.push('')
  }

  // Description overrides that hide most of the source help. Curation is
  // fine, but this is where stale content hides, so keep it reviewable.
  if (descriptionCoverage && descriptionCoverage.length > 0) {
    lines.push('### Curated descriptions replacing source help')
    lines.push('')
    lines.push('These overrides replace substantially longer help text from the rpk source. Confirm the curated version still carries every operational detail (or intentionally omits it):')
    lines.push('')
    lines.push('| Command | Override | Source help |')
    lines.push('|---------|----------|-------------|')
    for (const entry of descriptionCoverage.slice(0, 15)) {
      lines.push(`| \`${entry.commandPath}\` | ${entry.overrideChars} chars | ${entry.sourceChars} chars |`)
    }
    if (descriptionCoverage.length > 15) {
      lines.push(`| ... and ${descriptionCoverage.length - 15} more | | |`)
    }
    lines.push('')
  }

  // Likely typos in the rpk help text. They are fixed in the rpk source,
  // not in the overrides, so the summary routes them upstream.
  if (helpTextTypos && helpTextTypos.length > 0) {
    lines.push('### Possible typos in the rpk help text')
    lines.push('')
    lines.push('Fix these in the help text in redpanda-data/streaming-enterprise (or the plugin\'s source), not in rpk-overrides.json:')
    lines.push('')
    lines.push('| Command | Issue | Text |')
    lines.push('|---------|-------|------|')
    for (const typo of helpTextTypos.slice(0, 20)) {
      const where = typo.flag ? `${typo.command} ${typo.flag}` : typo.command
      lines.push(`| \`${where}\` | ${typo.kind} | ${typo.text.replace(/\|/g, '\\|')} |`)
    }
    if (helpTextTypos.length > 20) {
      lines.push(`| ... and ${helpTextTypos.length - 20} more | | |`)
    }
    lines.push('')
  }

  // Validation results
  if (validationResult) {
    lines.push('### Validation Report')
    lines.push('')

    const { summary } = validationResult

    if (summary.totalErrors === 0 && summary.totalWarnings === 0) {
      lines.push('✅ All files passed validation.')
    } else {
      // Summary table
      lines.push(`| Severity | Count |`)
      lines.push(`|----------|-------|`)
      if (summary.totalErrors > 0) {
        lines.push(`| ❌ Errors | ${summary.totalErrors} |`)
      }
      if (summary.totalWarnings > 0) {
        lines.push(`| ⚠️ Warnings | ${summary.totalWarnings} |`)
      }
      if (summary.totalInfo > 0) {
        lines.push(`| ℹ️ Info | ${summary.totalInfo} |`)
      }
      lines.push('')

      // Issues by rule
      if (Object.keys(summary.byRule).length > 0) {
        lines.push('<details>')
        lines.push('<summary>Issues by Rule</summary>')
        lines.push('')
        for (const [rule, counts] of Object.entries(summary.byRule)) {
          const parts = []
          if (counts.errors > 0) parts.push(`${counts.errors} errors`)
          if (counts.warnings > 0) parts.push(`${counts.warnings} warnings`)
          if (counts.info > 0) parts.push(`${counts.info} info`)
          lines.push(`- **${rule}**: ${parts.join(', ')}`)
        }
        lines.push('')
        lines.push('</details>')
        lines.push('')
      }

      // File details (errors only, limited)
      const filesWithErrors = validationResult.results.filter(r => r.errors.length > 0)
      if (filesWithErrors.length > 0) {
        lines.push('<details>')
        lines.push('<summary>Files with Errors</summary>')
        lines.push('')
        for (const result of filesWithErrors.slice(0, 10)) {
          lines.push(`**${result.file}**:`)
          for (const err of result.errors) {
            lines.push(`- Line ${err.line}: ${err.message}`)
          }
          lines.push('')
        }
        if (filesWithErrors.length > 10) {
          lines.push(`... and ${filesWithErrors.length - 10} more files with errors`)
          lines.push('')
        }
        lines.push('</details>')
        lines.push('')
      }
    }
  }

  // Footer
  lines.push('---')
  lines.push(`*Generated by rpk-docs automation*`)

  return lines.join('\n')
}

/**
 * Builds the resolver context that converts docs.redpanda.com URLs in rpk
 * help text into xrefs, the way the CRD generator converts Go doc comment
 * URLs: against the docs checkout (docsRoot, or the repo root when it holds
 * an antora.yml) plus any lender checkouts of other components. Returns null,
 * with a note, when there is no docs checkout; the pages then keep their raw
 * URLs, which the url-to-xref extension converts at build time.
 *
 * @param {Object} opts
 * @param {string} [opts.docsRoot]
 * @param {string[]} [opts.lenders]
 * @param {string} opts.repoRoot
 * @returns {Promise<Object|null>}
 */
async function prepareDocsLinkContext ({ docsRoot, lenders = [], repoRoot }) {
  const root = docsRoot
    ? path.resolve(docsRoot)
    : (repoRoot && fs.existsSync(path.join(repoRoot, 'antora.yml')) ? repoRoot : null)
  if (!root) {
    if (lenders.length) {
      throw new Error('--lender needs a docs checkout to convert against: run inside redpanda-data/docs or pass --docs-root')
    }
    console.log('No docs checkout to map against (pass --docs-root); docs.redpanda.com URLs in rpk help text are left as written.')
    return null
  }
  const { buildDocsResolverContext, describeResolverContext } = require('../../cli-utils/docs-links-to-xrefs')
  let context
  try {
    context = await buildDocsResolverContext(root, { lenders })
  } catch (err) {
    throw new Error(`Cannot map docs URLs to xrefs: ${err.message}`)
  }
  console.log(describeResolverContext(context, root))
  context.docsRoot = root
  return context
}

/**
 * Prints the outcome of the docs link conversion over the generated pages.
 */
function reportDocsLinks (docsLinks, outputDir, context) {
  if (!docsLinks || !context) return
  const { formatDocsLinkReport } = require('../../cli-utils/docs-links-to-xrefs')
  console.log(formatDocsLinkReport(docsLinks, `the rpk pages under ${outputDir}`, context))
}

/**
 * Run validation on generated output and return structured results
 * @param {string} outputDir - Directory containing generated docs
 * @param {Object} options - Validation options
 * @returns {Object} Validation results with summary
 */
function runValidation(outputDir, options = {}) {
  console.log('\nRunning validation on generated docs...')

  const validationOutput = validateDirectory(outputDir, {
    showInfo: options.showInfo || false,
    docsLinks: options.docsLinks || null
  })

  // Print console report
  console.log(formatResults(validationOutput, { showInfo: options.showInfo }))

  return validationOutput
}

module.exports = {
  handleRpkDocsGeneration,
  carryForwardFailedPlugins,
  fetchRpkTreeFromSource,
  locateRpkSourceStrings,
  fetchRpkTreeFromLinuxSource,
  acquireRpkBinary,
  buildRpkBinary,
  downloadRpkRelease,
  fetchPluginSubtree,
  recordPluginVersions,
  isolatedPluginEnv,
  parseCobraFlags,
  parseUrfaveFlags,
  parseHelpFlags,
  mergeVisibleDeprecationsIntoOverrides,
  makeLinkablePredicate,
  enrichPluginTreeWithFlags,
  parseCobraUsageArgs,
  fillUsageArgsFromHelp,
  fillPluginFlags,
  pluginTreeHasFlags,
  fetchLatestPluginVersion,
  pluginNodeHasRealCommands,
  pluginInstalled,
  replaceHomeDir,
  pluginFlagSourcesFromTree,
  splicePluginNode,
  preserveLinuxOnlyCommands,
  REFRESHABLE_PLUGINS,
  MAIN_ONLY_PLUGINS,
  resolveTargetBranch,
  mainOnlyPluginsToProtect,
  PLUGIN_INSTALL_VERSION_FLAGS,
  PLUGIN_MANIFEST_SLUGS,
  getRequiredGoVersion,
  prepareSourceFromRef,
  detectLinuxOnlyFromSource,
  addPlatformMarkersFromSource,
  detectPlugins,
  isPlugin,
  findLocalSource,
  loadOverrides,
  saveVersionedJson,
  loadVersionedJson,
  getLatestDocumentedVersion,
  countCommands,
  getPlatformDescription,
  getCurrentPlatform,
  updateOverridesWithIntroducedVersions,
  isPluginStampAttributable,
  attributablePluginSet,
  fetchPluginManifestVersions,
  // Exported for tests to seed manifest data without network access
  pluginManifestVersionsCache,
  filterDiffForWhatsNew,
  FULL_REGEN_WHATS_NEW_EXCLUDED_SUBTREES,
  WHATS_NEW_EXCLUDED_SUBTREES,
  dropExcludedFromDiff,
  computeDescriptionCoverage,
  updateWhatsNewFile,
  KNOWN_PLUGINS,
  extractCommandPaths,
  detectLinuxOnlyByComparison,
  PLATFORMS,
  COMMON_SOURCE_LOCATIONS,
  generatePRSummary,
  runValidation,
  prepareDocsLinkContext
}
