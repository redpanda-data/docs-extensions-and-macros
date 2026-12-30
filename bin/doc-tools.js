#!/usr/bin/env node

'use strict'

// Load environment variables from .env file if it exists
require('dotenv').config()

const { spawnSync } = require('child_process')
const os = require('os')
const { Command, Option } = require('commander')
const path = require('path')
const fs = require('fs')

// Import extracted utility modules
const { findRepoRoot, resolveInsideRepo, fail, commonOptions } = require('../cli-utils/doc-tools-utils')
const {
  requireTool,
  requireCmd,
  verifyCrdDependencies,
  verifyHelmDependencies,
  verifyPropertyDependencies,
  verifyMetricsDependencies
} = require('../cli-utils/dependencies')
const {
  runClusterDocs,
  diffDirs,
  generatePropertyComparisonReport,
  updatePropertyOverridesWithVersion,
  updatePropertiesJsonWithVersion,
  repairPropertyAnchorsInJson,
  cleanupOldDiffs,
  resolveDiffBaseline
} = require('../cli-utils/diff-utils')

// Import other utilities
const { determineDocsBranch } = require('../cli-utils/self-managed-docs-branch.js')
const fetchFromGithub = require('../tools/fetch-from-github.js')
const { getAntoraValue, setAntoraValue, setRedpandaTagAttributes } = require('../cli-utils/antora-utils')

// --------------------------------------------------------------------
// Main CLI Definition
// --------------------------------------------------------------------
const programCli = new Command()

const pkg = require('../package.json')
const { generatedMarker } = require('../cli-utils/generated-marker')
programCli
  .name('doc-tools')
  .description('Redpanda Document Automation CLI')
  .version(pkg.version)

// ====================================================================
// TOP-LEVEL COMMANDS
// ====================================================================

/**
 * install-test-dependencies
 *
 * @description
 * Installs all packages and dependencies required for documentation testing workflows.
 * This includes Redpanda Docker images, Python virtual environments for property extraction,
 * and other test dependencies.
 *
 * @why
 * Setting up a documentation environment requires multiple dependencies across different
 * package managers (npm, pip, Docker). This command automates the entire setup process.
 *
 * @example
 * # Set up a new documentation environment
 * npx doc-tools install-test-dependencies
 *
 * # Use in CI/CD before running doc tests
 * - run: npx doc-tools install-test-dependencies
 * - run: npm test
 *
 * @requirements
 * - Node.js and npm
 * - Python 3.9 or higher
 * - Docker (for some dependencies)
 * - Network access to https://rpk.redpanda.com (rpk is downloaded from the
 *   rpk distribution CDN and checksum-verified; no GitHub token needed).
 *   Optional: RPK_VERSION=vX.Y.Z pins the rpk version. Without it, the
 *   newest GA is resolved from streaming-enterprise tags when a GitHub token
 *   is available, otherwise from latest/ on the CDN.
 */
programCli
  .command('install-test-dependencies')
  .description('Install packages for doc test workflows')
  .action(() => {
    const scriptPath = path.join(__dirname, '../cli-utils/install-test-dependencies.sh')
    const result = spawnSync(scriptPath, { stdio: 'inherit', shell: true })
    process.exit(result.status)
  })

/**
 * get-redpanda-version
 *
 * @description
 * Fetches the latest Redpanda version from GitHub releases. Can retrieve either stable
 * releases or beta/RC versions. Returns the version in format "v25.3.1" which can be
 * used directly with other doc-tools commands.
 *
 * @why
 * Documentation must reference the correct current version. This command ensures version
 * numbers are accurate and can be used in CI/CD pipelines or before generating
 * version-specific documentation. The version is fetched from GitHub releases, which is
 * the source of truth for Redpanda releases.
 *
 * @example
 * # Get latest stable version
 * npx doc-tools get-redpanda-version
 * # Output: v25.3.1
 *
 * # Get latest beta/RC version
 * npx doc-tools get-redpanda-version --beta
 * # Output: v26.1.1-rc1
 *
 * # Auto-detect from antora.yml prerelease flag
 * cd docs-site
 * npx doc-tools get-redpanda-version --from-antora
 *
 * # Use in CI/CD or scripts
 * VERSION=$(npx doc-tools get-redpanda-version)
 * npx doc-tools generate property-docs --tag $VERSION
 *
 * @requirements
 * - Internet connection to access GitHub API
 * - A GitHub token with access to redpanda-data/streaming-enterprise, which is
 *   private. Redpanda releases are published there now, and the old public repo
 *   is frozen, so this command exits rather than report a stale version when it
 *   has no token. Resolved from REDPANDA_GITHUB_TOKEN, ACTIONS_BOT_TOKEN,
 *   GITHUB_TOKEN, VBOT_GITHUB_API_TOKEN, GH_TOKEN, or GIT_CREDENTIALS, in that
 *   priority order (an API call, so the git credential is the last resort)
 */
programCli
  .command('get-redpanda-version')
  .description('Print the latest Redpanda version')
  .option('--beta', 'Return the latest RC (beta) version if available')
  .option('--from-antora', 'Read prerelease flag from local antora.yml')
  .action(async (options) => {
    try {
      await require('../tools/get-redpanda-version.js')(options)
    } catch (err) {
      console.error(`Error: ${err.message}`)
      process.exit(1)
    }
  })

/**
 * get-console-version
 *
 * @description
 * Fetches the latest Redpanda Console version from GitHub releases. Can retrieve either
 * stable releases or beta versions. Returns the version in format "v2.7.2" which can be
 * used for documentation references and Docker image tags.
 *
 * @why
 * Console is released separately from Redpanda core. This command keeps Console
 * documentation in sync with releases and provides the correct version for Docker
 * Compose files and deployment documentation.
 *
 * @example
 * # Get latest stable Console version
 * npx doc-tools get-console-version
 * # Output: v2.7.2
 *
 * # Get latest beta version
 * npx doc-tools get-console-version --beta
 * # Output: v2.8.0-beta1
 *
 * # Auto-detect from antora.yml prerelease flag
 * cd docs-site
 * npx doc-tools get-console-version --from-antora
 *
 * # Use in Docker Compose documentation
 * CONSOLE_VERSION=$(npx doc-tools get-console-version)
 * echo "image: redpandadata/console:$CONSOLE_VERSION"
 *
 * @requirements
 * - Internet connection to access GitHub API
 * - GitHub API rate limits apply (60 requests/hour unauthenticated)
 */
programCli
  .command('get-console-version')
  .description('Print the latest Console version')
  .option('--beta', 'Return the latest beta version if available')
  .option('--from-antora', 'Read prerelease flag from local antora.yml')
  .action(async (options) => {
    try {
      await require('../tools/get-console-version.js')(options)
    } catch (err) {
      console.error(`Error: ${err.message}`)
      process.exit(1)
    }
  })

/**
 * get-antora-value
 *
 * @description
 * Reads a value from antora.yml using a dot-separated key path.
 * Useful for retrieving version attributes and other configuration in CI/CD pipelines.
 *
 * @why
 * Automation workflows need to read the currently documented versions from antora.yml
 * to determine what version to diff against when generating updated documentation.
 *
 * @example
 * # Get the latest documented Redpanda version
 * npx doc-tools get-antora-value asciidoc.attributes.latest-redpanda-tag
 * # Output: v26.1.9
 *
 * # Get the component name
 * npx doc-tools get-antora-value name
 * # Output: ROOT
 *
 * @requirements
 * - Must run from directory containing antora.yml or antora.yaml
 */
programCli
  .command('get-antora-value')
  .description('Read a value from antora.yml by dot-path (e.g., asciidoc.attributes.latest-redpanda-tag)')
  .argument('<keyPath>', 'Dot-separated path to the value (e.g., asciidoc.attributes.latest-redpanda-tag)')
  .action((keyPath) => {
    const value = getAntoraValue(keyPath)
    if (value === undefined) {
      process.exit(1)
    }
    console.log(value)
  })

/**
 * set-antora-value
 *
 * @description
 * Sets a value in antora.yml using a dot-separated key path.
 * Uses surgical text replacement to preserve formatting and comments.
 *
 * @why
 * Automation workflows need to update version attributes in antora.yml
 * after generating documentation to track the currently documented version.
 *
 * @example
 * # Update the latest rpk version
 * npx doc-tools set-antora-value asciidoc.attributes.latest-rpk-version v26.2.0
 *
 * # Update the latest Redpanda version
 * npx doc-tools set-antora-value asciidoc.attributes.latest-redpanda-tag v26.2.0
 *
 * @requirements
 * - Must run from directory containing antora.yml or antora.yaml
 */
programCli
  .command('set-antora-value')
  .description('Set a value in antora.yml by dot-path (e.g., asciidoc.attributes.latest-rpk-version)')
  .argument('<keyPath>', 'Dot-separated path to the value (e.g., asciidoc.attributes.latest-rpk-version)')
  .argument('<value>', 'The value to set')
  .action((keyPath, value) => {
    const success = setAntoraValue(keyPath, value)
    if (!success) {
      console.error(`Failed to set ${keyPath}`)
      process.exit(1)
    }
    console.log(`Set ${keyPath} = ${value}`)
  })

/**
 * link-readme
 *
 * @description
 * Creates a symbolic link from a project's README.adoc file into the Antora documentation
 * structure. This allows project README files to be included in the documentation site
 * without duplication. The command creates the necessary directory structure and establishes
 * a symlink in docs/modules/<module>/pages/ that points to the project's README.adoc.
 *
 * @why
 * Documentation repositories often contain multiple sub-projects (like labs or examples)
 * that have their own README files. Rather than manually copying these files into the
 * Antora structure (which creates maintenance burden), symlinks keep the content in one
 * place while making it available to Antora. Changes to the project README automatically
 * appear in the docs site.
 *
 * @example
 * # Link a lab project README into documentation
 * npx doc-tools link-readme \
 *   --subdir labs/docker-compose \
 *   --target docker-compose-lab.adoc
 *
 * # Link multiple lab READMEs
 * npx doc-tools link-readme -s labs/kubernetes -t k8s-lab.adoc
 * npx doc-tools link-readme -s labs/terraform -t terraform-lab.adoc
 *
 * # The symlink structure created:
 * # docs/modules/labs/pages/docker-compose-lab.adoc -> ../../../../labs/docker-compose/README.adoc
 *
 * @requirements
 * - Must run from repository root
 * - Target project must have README.adoc file
 * - Operating system must support symbolic links
 */
programCli
  .command('link-readme')
  .description('Symlink a README.adoc into docs/modules/<module>/pages/')
  .requiredOption('-s, --subdir <subdir>', 'Relative path to the lab project subdirectory')
  .requiredOption('-t, --target <filename>', 'Name of the target AsciiDoc file in pages/')
  .action((options) => {
    const repoRoot = findRepoRoot()
    const normalized = options.subdir.replace(/\/+$/, '')
    const moduleName = normalized.split('/')[0]

    const projectDir = path.join(repoRoot, normalized)
    const pagesDir = path.join(repoRoot, 'docs', 'modules', moduleName, 'pages')
    const sourceFile = path.join(projectDir, 'README.adoc')
    const destLink = path.join(pagesDir, options.target)

    if (!fs.existsSync(projectDir)) {
      console.error(`Error: Project directory not found: ${projectDir}`)
      process.exit(1)
    }
    if (!fs.existsSync(sourceFile)) {
      console.error(`Error: README.adoc not found in ${projectDir}`)
      process.exit(1)
    }

    fs.mkdirSync(pagesDir, { recursive: true })
    const relPath = path.relative(pagesDir, sourceFile)

    try {
      if (fs.existsSync(destLink)) {
        const stat = fs.lstatSync(destLink)
        if (stat.isSymbolicLink()) fs.unlinkSync(destLink)
        else fail(`Destination already exists and is not a symlink: ${destLink}`)
      }
      fs.symlinkSync(relPath, destLink)
      console.log(`Done: Linked ${relPath} → ${destLink}`)
    } catch (err) {
      fail(`Failed to create symlink: ${err.message}`)
    }
  })

/**
 * fetch
 *
 * @description
 * Downloads specific files or directories from GitHub repositories without cloning the entire
 * repository. Uses the GitHub API to fetch content and saves it to a local directory. Useful
 * for grabbing examples, configuration files, or documentation snippets from other repositories.
 * Supports both individual files and entire directories.
 *
 * @why
 * Documentation often needs to reference or include files from other repositories (examples,
 * configuration templates, code samples). Cloning entire repositories is inefficient when you
 * only need specific files. This command provides targeted fetching, saving bandwidth and time.
 * It's particularly useful in CI/CD pipelines where you need specific assets without full clones.
 *
 * @example
 * # Fetch a specific configuration file
 * npx doc-tools fetch \
 *   --owner redpanda-data \
 *   --repo redpanda \
 *   --remote-path docker/docker-compose.yml \
 *   --save-dir examples/
 *
 * # Fetch an entire directory of examples
 * npx doc-tools fetch \
 *   -o redpanda-data \
 *   -r connect-examples \
 *   -p pipelines/mongodb \
 *   -d docs/modules/examples/attachments/
 *
 * # Fetch with custom filename
 * npx doc-tools fetch \
 *   -o redpanda-data \
 *   -r helm-charts \
 *   -p charts/redpanda/values.yaml \
 *   -d examples/ \
 *   --filename redpanda-values-example.yaml
 *
 * @requirements
 * - Internet connection to access GitHub API
 * - GitHub API rate limits apply (60 requests/hour unauthenticated, 5000 with token)
 * - For private repositories: GitHub token with repo permissions
 */
programCli
  .command('fetch')
  .description('Fetch a file or directory from GitHub and save it locally')
  .requiredOption('-o, --owner <owner>', 'GitHub repo owner or org')
  .requiredOption('-r, --repo <repo>', 'GitHub repo name')
  .requiredOption('-p, --remote-path <path>', 'Path in the repo to fetch')
  .requiredOption('-d, --save-dir <dir>', 'Local directory to save into')
  .option('-f, --filename <name>', 'Custom filename to save as')
  .action(async (options) => {
    try {
      await fetchFromGithub(
        options.owner,
        options.repo,
        options.remotePath,
        options.saveDir,
        options.filename
      )
      console.log(`Done: Fetched to ${options.saveDir}`)
    } catch (err) {
      console.error(`Error: ${err.message}`)
      process.exit(1)
    }
  })

/**
 * setup-mcp
 *
 * @description
 * Configures the Redpanda Docs MCP (Model Context Protocol) server for Claude Code or
 * Claude Desktop. Automatically detects the installed application, updates the appropriate
 * configuration file, and enables Claude to use doc-tools commands through natural conversation.
 * Supports both production (npm package) and local development modes.
 *
 * @why
 * Manual MCP configuration requires editing JSON configuration files in the correct location
 * with the correct schema. This command handles all setup automatically, including path
 * detection, configuration merging, and validation. It enables AI-assisted documentation
 * workflows where writers can use natural language to run doc-tools commands.
 *
 * @example
 * # Auto-detect and configure for Claude Code or Desktop
 * npx doc-tools setup-mcp
 *
 * # Configure for local development (run from this repository)
 * cd /path/to/docs-extensions-and-macros
 * npx doc-tools setup-mcp --local
 *
 * # Force update existing configuration
 * npx doc-tools setup-mcp --force
 *
 * # Target specific application
 * npx doc-tools setup-mcp --target code
 * npx doc-tools setup-mcp --target desktop
 *
 * # Check current configuration status
 * npx doc-tools setup-mcp --status
 *
 * # After setup, restart Claude Code and use natural language
 * "What's the latest Redpanda version?"
 * "Generate property docs for v25.3.1"
 *
 * @requirements
 * - Claude Code or Claude Desktop must be installed
 * - For --local mode: must run from docs-extensions-and-macros repository
 * - After setup: restart Claude Code/Desktop to load the MCP server
 */
programCli
  .command('setup-mcp')
  .description('Configure the Redpanda Docs MCP server for Claude Code/Desktop')
  .option('--force', 'Force update even if already configured', false)
  .option('--target <type>', 'Target application: auto, code, or desktop', 'auto')
  .option('--local', 'Use local development mode (requires running from this repo)', false)
  .option('--status', 'Show current MCP server configuration status', false)
  .action(async (options) => {
    try {
      const { setupMCP, showStatus, printNextSteps } = require('../cli-utils/setup-mcp.js')

      if (options.status) {
        showStatus()
        return
      }

      const result = await setupMCP({
        force: options.force,
        target: options.target,
        local: options.local
      })

      if (result.success) {
        printNextSteps(result)
        process.exit(0)
      } else {
        console.error(`Error: Setup failed: ${result.error}`)
        process.exit(1)
      }
    } catch (err) {
      console.error(`Error: ${err.message}`)
      process.exit(1)
    }
  })

/**
 * @description Validate the MCP server configuration including tools and resources.
 * @why Use this command to verify the MCP server is properly configured.
 * @example
 * # Validate MCP configuration
 * npx doc-tools validate-mcp
 * @requirements None.
 */
programCli
  .command('validate-mcp')
  .description('Validate MCP server configuration (tools, resources)')
  .action(() => {
    const {
      validateMcpConfiguration,
      formatValidationResults
    } = require('./mcp-tools/mcp-validation')

    // Tools are defined in doc-tools-mcp.js - we validate the structure
    const tools = [
      { name: 'get_antora_structure', description: 'Get Antora documentation structure' },
      { name: 'get_redpanda_version', description: 'Get latest Redpanda version' },
      { name: 'get_console_version', description: 'Get latest Console version' },
      { name: 'generate_property_docs', description: 'Generate property documentation' },
      { name: 'generate_metrics_docs', description: 'Generate metrics documentation' },
      { name: 'generate_rpk_docs', description: 'Generate rpk CLI documentation' },
      { name: 'generate_rpcn_connector_docs', description: 'Generate connector documentation' },
      { name: 'generate_helm_docs', description: 'Generate Helm chart documentation' },
      { name: 'generate_crd_docs', description: 'Generate CRD documentation' },
      { name: 'generate_cloud_regions', description: 'Generate cloud regions documentation' },
      { name: 'generate_bundle_openapi', description: 'Bundle OpenAPI specifications' },
      { name: 'review_generated_docs', description: 'Review generated documentation' },
      { name: 'audit_overrides', description: 'Audit docs-side overrides against extracted source strings' },
      { name: 'run_doc_tools_command', description: 'Run raw doc-tools command' },
      { name: 'get_job_status', description: 'Get background job status' },
      { name: 'list_jobs', description: 'List background jobs' }
    ]

    const resources = [
      {
        uri: 'redpanda://personas',
        name: 'Repository Personas',
        description: 'Target audience personas loaded from docs-data/personas.yaml'
      }
    ]

    try {
      console.log('Validating MCP configuration...')
      const validation = validateMcpConfiguration({ tools, resources })
      const output = formatValidationResults(validation, { tools, resources })
      console.log('\n' + output)

      if (!validation.valid) {
        process.exit(1)
      }
    } catch (err) {
      console.error(`Error: Validation failed: ${err.message}`)
      process.exit(1)
    }
  })

/**
 * @description Copy this package's docs-data/*.schema.json files into a
 * content repo's own docs-data/ (the file that documents docs-data/x.json
 * lives alongside x.json itself, so a writer can change both in one PR
 * without waiting on a package release first). Run this after bumping
 * @redpanda-data/docs-extensions-and-macros so the local copy picks up
 * whatever changed upstream.
 * @why Nothing keeps a content repo's schema copy in sync with this
 * package's copy today, in either direction. A content repo's copy can
 * legitimately be ahead of this package's (confirmed happening in
 * practice: the docs repo's rpk-overrides.schema.json documents a real,
 * working `asPartial` override field that this package's own copy is
 * missing) — overwriting it in that case would delete real, correct
 * documentation, not fix drift. This only overwrites when this package's
 * copy is a strict superset of the destination; otherwise it reports which
 * keys only the destination has and leaves the file alone (status
 * 'diverged') unless --force is passed. --check never writes, for a CI
 * gate. A schema is also only synced into a repo that is plausibly its
 * home: one that already has the schema, or that has the *.json the schema
 * documents. Anything else is reported as 'not for this repo' and skipped,
 * and never counts as drift. kapa-source-groups.json is the reason: it is
 * generated into this package and read from node_modules by an Antora
 * extension, so it never lives in a content repo at all, and planting its
 * schema in redpanda-data/docs would leave a file describing data that repo
 * will never have, with --check reporting its absence as drift on every run
 * afterwards.
 * @example
 * # Sync into ./docs-data (writes any missing or out-of-date schema)
 * npx doc-tools sync-schemas
 *
 * # Report drift without writing -- exits 1 if anything is out of sync
 * npx doc-tools sync-schemas --check
 *
 * # Sync into a non-default location
 * npx doc-tools sync-schemas --dest path/to/docs-data
 *
 * # Overwrite even a destination that has diverged (rarely correct --
 * # read the 'diverged' output first; it names what would be lost)
 * npx doc-tools sync-schemas --force
 * @requirements None.
 */
programCli
  .command('sync-schemas')
  .description("Sync this package's docs-data/*.schema.json into a content repo's docs-data/")
  .option('--dest <path>', 'Destination docs-data directory', 'docs-data')
  .option('--check', 'Report drift without writing; exit 1 if any schema is missing, out of date, or diverged')
  .option('--force', 'Overwrite even a destination that has diverged (has content this package lacks)')
  .action((options) => {
    const { syncSchemas } = require('../cli-utils/sync-schemas')

    try {
      const { destDir, results, drift } = syncSchemas({
        destDir: options.dest,
        check: Boolean(options.check),
        force: Boolean(options.force),
      })

      if (results.length === 0) {
        console.log('No *.schema.json files found in this package to sync.')
        process.exit(0)
      }

      console.log(`${options.check ? 'Checking' : 'Syncing'} against: ${destDir}`)
      console.log('')
      let hasUnresolvedDivergence = false
      for (const { name, status, destOnlyPaths } of results) {
        const label = {
          unchanged: '✓ up to date',
          created: '+ created',
          updated: '↻ updated',
          diverged: options.force ? '↻ updated (forced)' : '⚠ diverged, left alone',
          'not-applicable': '- not for this repo',
        }[status]
        console.log(`  ${label}  ${name}`)
        if (status === 'not-applicable') {
          // Said out loud, because a silently missing schema looks like a bug.
          console.log(`      no ${name.replace(/\.schema\.json$/, '.json')} here, so this schema has no data file to document`)
        }
        if (status === 'diverged' && !options.force) {
          hasUnresolvedDivergence = true
          for (const p of destOnlyPaths) console.log(`      only in the destination: ${p}`)
        }
      }
      console.log('')

      if (options.check) {
        if (drift) {
          const hint = hasUnresolvedDivergence
            ? 'A diverged file needs a human decision (see paths above), not just a re-run.'
            : 'Run `npx doc-tools sync-schemas` to fix.'
          console.log(`✗ One or more schemas are out of date. ${hint}`)
          process.exit(1)
        }
        console.log('✓ All schemas are in sync.')
        process.exit(0)
      }

      if (hasUnresolvedDivergence) {
        console.log('⚠ Synced what was safe to sync. One or more files diverged and were left alone -- see paths above. Re-run with --force only after confirming the destination-only content should be lost.')
        process.exit(1)
      }

      console.log(drift ? '✓ Synced.' : '✓ Already in sync -- nothing to do.')
      process.exit(0)
    } catch (err) {
      console.error(`Error: ${err.message}`)
      process.exit(1)
    }
  })

/**
 * @description Show MCP server version information including available tools
 * and optionally usage statistics from previous sessions.
 * @why Use this command to see what MCP capabilities are available.
 * @example
 * # Show version and capabilities
 * npx doc-tools mcp-version
 *
 * # Show with usage statistics
 * npx doc-tools mcp-version --stats
 * @requirements None.
 */
programCli
  .command('mcp-version')
  .description('Show MCP server version and configuration information')
  .option('--stats', 'Show usage statistics if available', false)
  .action((options) => {
    const packageJson = require('../package.json')

    const tools = [
      { name: 'get_antora_structure', description: 'Get Antora documentation structure' },
      { name: 'get_redpanda_version', description: 'Get latest Redpanda version' },
      { name: 'get_console_version', description: 'Get latest Console version' },
      { name: 'generate_property_docs', description: 'Generate property documentation' },
      { name: 'generate_metrics_docs', description: 'Generate metrics documentation' },
      { name: 'generate_rpk_docs', description: 'Generate rpk CLI documentation' },
      { name: 'generate_rpcn_connector_docs', description: 'Generate connector documentation' },
      { name: 'generate_helm_docs', description: 'Generate Helm chart documentation' },
      { name: 'generate_crd_docs', description: 'Generate CRD documentation' },
      { name: 'generate_cloud_regions', description: 'Generate cloud regions documentation' },
      { name: 'generate_bundle_openapi', description: 'Bundle OpenAPI specifications' },
      { name: 'review_generated_docs', description: 'Structural validation of generated docs' },
      { name: 'run_doc_tools_command', description: 'Run raw doc-tools command' },
      { name: 'get_job_status', description: 'Get background job status' },
      { name: 'list_jobs', description: 'List background jobs' }
    ]

    const resources = [
      {
        uri: 'redpanda://personas',
        name: 'Repository Personas',
        description: 'Loaded from docs-data/personas.yaml'
      }
    ]

    console.log('Redpanda Doc Tools MCP Server')
    console.log('='.repeat(60))
    console.log(`Server version: ${packageJson.version}`)
    console.log('')

    console.log(`Tools (${tools.length} available):`)
    tools.forEach(tool => {
      console.log(`  - ${tool.name}`)
      console.log(`    ${tool.description}`)
    })
    console.log('')

    console.log(`Resources (${resources.length} available):`)
    resources.forEach(resource => {
      console.log(`  - ${resource.name}`)
      console.log(`    URI: ${resource.uri}`)
      console.log(`    ${resource.description}`)
    })
    console.log('')

    console.log('Note: Prompts and most resources have been migrated to')
    console.log('the docs-team-standards Claude Code plugin.')
    console.log('')

    if (options.stats) {
      const statsPath = path.join(os.tmpdir(), 'mcp-usage-stats.json')
      if (fs.existsSync(statsPath)) {
        try {
          const stats = JSON.parse(fs.readFileSync(statsPath, 'utf8'))
          console.log('Usage Statistics:')
          console.log('='.repeat(60))

          if (stats.tools && Object.keys(stats.tools).length > 0) {
            console.log('\nTool Usage:')
            Object.entries(stats.tools)
              .sort(([, a], [, b]) => b.count - a.count)
              .forEach(([name, data]) => {
                console.log(`  ${name}:`)
                console.log(`    Invocations: ${data.count}`)
                if (data.errors > 0) {
                  console.log(`    Errors: ${data.errors}`)
                }
              })
          }
        } catch (err) {
          console.error('Failed to parse usage statistics:', err.message)
        }
      } else {
        console.log('No usage statistics available yet.')
        console.log('Statistics are exported when the MCP server shuts down.')
      }
    }

    console.log('')
    console.log('For more information, see:')
    console.log('  mcp/WRITER_EXTENSION_GUIDE.adoc')
    console.log('  mcp/README.adoc')
  })

/**
 * check-dispatch-graph
 *
 * @description
 * Health check for the repository_dispatch graph that connects Redpanda's
 * engineering repos to its docs repos. Reads every workflow file on each
 * configured repo's default branch, pairs the senders (peter-evans/repository-dispatch,
 * `gh api .../dispatches`, curl, github-script) with the listeners
 * (`on.repository_dispatch.types`), and reads each workflow's recent runs from
 * the Actions API. Reports senders with no listener, docs listeners with no
 * sender (informational when a cron backstops them), senders that have never
 * fired, receivers failing more than the threshold, receiver payload variants
 * no sender dispatches, and edges dispatched from more than one repo.
 *
 * @why
 * A repository_dispatch is accepted with HTTP 204 whether or not a listener
 * exists, and a receiver that fails every run looks, from the sender's side,
 * exactly like one that works. Breaks in this graph went unnoticed for weeks
 * until someone read the receivers' run history by hand. This command reads it
 * by script, and .github/workflows/check-dispatch-graph.yml runs it weekly,
 * files one issue, and closes it on the first run that finds the graph healthy.
 *
 * Exit codes: 0 clean, 1 findings (the output ends with the line
 * DISPATCH_GRAPH_FINDINGS_CONFIRMED), 2 could not run (a repo or runs query
 * could not be read, so the graph is incomplete; never reported as clean).
 *
 * @example
 * # Check the default repo set against the live org
 * export REDPANDA_GITHUB_TOKEN=...   # or GH_TOKEN; must read the private docs repos
 * npx doc-tools check-dispatch-graph
 *
 * # Machine-readable
 * npx doc-tools check-dispatch-graph --json > dispatch-graph.json
 *
 * # A narrower set of repos (role decides which side a missing counterpart is reported on)
 * npx doc-tools check-dispatch-graph --repos redpanda-data/helm-charts:engineering,redpanda-data/docs:docs
 *
 * @requirements
 * - A GitHub token that can read every configured repo and its Actions runs
 *   (REDPANDA_GITHUB_TOKEN, ACTIONS_BOT_TOKEN, GITHUB_TOKEN or GH_TOKEN). The
 *   docs repos are private, so an unauthenticated run exits 2.
 */
programCli
  .command('check-dispatch-graph')
  .description('Check the repository_dispatch graph between engineering and docs repos: senders without listeners, listeners without senders, never-fired senders, failing receivers (exit 0 clean, 1 findings, 2 could not run)')
  .option('--repos <list>', 'Comma-separated owner/name[:role] entries (role engineering or docs) replacing the default repo set')
  .option('--fail-threshold <fraction>', 'Flag a receiver whose fail rate over the window is above this fraction', '0.5')
  .option('--window <n>', 'How many of the newest runs the fail rate is computed over', '20')
  .option('--per-page <n>', 'How many runs to fetch per workflow (max 100)', '50')
  .option('--json', 'Print the full result as JSON instead of the table')
  .action(async (options) => {
    const { runCheck, formatReport, createGitHubApi, DEFAULT_REPOS, SENTINEL } = require('../tools/dispatch-graph/check-dispatch-graph')

    let repos = DEFAULT_REPOS
    if (options.repos) {
      repos = String(options.repos).split(',').map((entry) => entry.trim()).filter(Boolean).map((entry) => {
        const [repo, role = 'docs'] = entry.split(':')
        if (!/^[^/]+\/[^/]+$/.test(repo) || !['engineering', 'docs'].includes(role)) {
          console.error(`Error: --repos entry "${entry}" must be owner/name or owner/name:engineering|docs`)
          process.exit(2)
        }
        return { repo, role }
      })
    }
    const threshold = Number(options.failThreshold)
    const window = Number(options.window)
    const perPage = Number(options.perPage)
    if (!(threshold >= 0 && threshold <= 1) || !(window > 0) || !(perPage > 0 && perPage <= 100)) {
      console.error('Error: --fail-threshold must be 0..1, --window > 0, --per-page 1..100')
      process.exit(2)
    }

    // Exit 2 is reserved for "could not find out", so the weekly job can tell
    // "an edge is broken" apart from "the API was down" and not file a false
    // issue. An unauthenticated run cannot read the private docs repos and
    // lands here too; it must never pass as clean.
    let result
    try {
      const octokit = require('../cli-utils/octokit-client')
      result = await runCheck({ repos, api: createGitHubApi(octokit), threshold, window, perPage })
    } catch (err) {
      console.error(`Error: Could not check the dispatch graph: ${err.message}`)
      process.exit(2)
    }

    if (options.json) {
      console.log(JSON.stringify(result, null, 2))
    } else {
      console.log(formatReport(result))
    }

    if (result.exitCode === 2) {
      console.error(`\nError: ${result.unreadable.length} repo(s) or run record(s) could not be read, so the graph is incomplete. Not a clean result.`)
      process.exit(2)
    }
    if (result.exitCode === 1) {
      // Printed only where findings were actually established; the weekly
      // script requires this line before filing an issue, so a usage error or
      // a crash (both exit 1 under Commander) can never file one.
      if (!options.json) console.log(`\n${SENTINEL}`)
      process.exit(1)
    }
    process.exit(0)
  })

// ====================================================================
// GENERATE SUBCOMMAND GROUP
// ====================================================================

const automation = new Command('generate').description('Run docs automations')

/**
 * generate metrics-docs
 *
 * @description
 * Generates comprehensive metrics reference documentation by running Redpanda in Docker and
 * scraping the `/public_metrics` Prometheus endpoint. Starts a Redpanda cluster with the
 * specified version, waits for it to be ready, collects all exposed metrics, parses the
 * Prometheus format, and generates categorized AsciiDoc documentation. Optionally compares
 * metrics between versions to identify new, removed, or changed metrics.
 *
 * @why
 * Redpanda exposes hundreds of metrics for monitoring and observability. Manual documentation
 * of metrics is error-prone and becomes outdated as new metrics are added or existing ones
 * change. This automation ensures metrics documentation accurately reflects what Redpanda
 * actually exports at each version. Running Redpanda in Docker and scraping metrics directly
 * is the only reliable way to capture the complete and accurate metrics set.
 *
 * @example
 * # Basic: Generate metrics docs for a specific version
 * npx doc-tools generate metrics-docs --tag v25.3.1
 *
 * # Compare metrics between versions to see what changed
 * npx doc-tools generate metrics-docs \
 *   --tag v25.3.1 \
 *   --diff v25.2.1
 *
 * # Use custom Docker repository
 * npx doc-tools generate metrics-docs \
 *   --tag v25.3.1 \
 *   --docker-repo docker.redpanda.com/redpandadata/redpanda
 *
 * # Full workflow: document new release
 * VERSION=$(npx doc-tools get-redpanda-version)
 * npx doc-tools generate metrics-docs --tag $VERSION
 *
 * @requirements
 * - Docker must be installed and running
 * - Port 9644 must be available (Redpanda metrics endpoint)
 * - Sufficient disk space for Docker image
 * - Internet connection to pull Docker images
 */
automation
  .command('metrics-docs')
  .description('Generate JSON and AsciiDoc documentation for Redpanda metrics. Defaults to branch "dev" if neither --tag nor --branch is specified.')
  .option('-t, --tag <tag>', 'Git tag for released content (GA/beta)')
  .option('-b, --branch <branch>', 'Branch name for in-progress content')
  .option('--docker-repo <repo>', 'Docker repository to use', commonOptions.dockerRepo)
  .option('--console-tag <tag>', 'Redpanda Console version to use', commonOptions.consoleTag)
  .option('--console-docker-repo <repo>', 'Docker repository for Console', commonOptions.consoleDockerRepo)
  .option('--diff <oldTag>', 'Also diff autogenerated metrics from <oldTag> → <tag>')
  .option('--output-dir <dir>', 'Write metrics.json and the AsciiDoc outputs here instead of autogenerated/<tag>/metrics. The reference pages (with --write-pages) and the --diff old side still go to their usual places')
  .option('--write-pages', 'Also overwrite modules/reference/pages/*-metrics-reference.adoc. Off by default because the committed pages are hand-curated')
  .option('--skip-pages', 'Leave the reference pages alone (the default; kept for existing callers, and wins over --write-pages)')
  .option('--ready-timeout <seconds>', 'Fail if the cluster is not healthy within this many seconds (default: CLUSTER_READY_TIMEOUT or 300)')
  .option('--settle-timeout <seconds>', 'Stop waiting for new metric families after this many seconds (default: METRICS_SETTLE_MAX or 300)')
  .option('--source-repo <path>', 'Local clone of the Redpanda source that has the tag or branch. The run then lists every metric family the source registers. A metric the scrape misses is still documented, from source and without labels, and is listed in metrics-gaps.json in the output directory')
  .option('--overrides <path>', 'Metric overrides to merge into redpanda-metrics-<tag>.json (docs-data/metric-overrides.json): reader text, sections, usage, and the labels of a metric the cluster did not export')
  .option('--retire-overrides', 'With --overrides and --source-repo or --inventory, delete from that file every part that no longer changes anything: text that now matches Redpanda, text marked retirement_pending, labels that stood in for a metric the cluster now exports, and the whole override of a metric that an earlier dataset in --dataset-dir has and the source no longer registers')
  .option('--strict', 'With --source-repo, fail and write nothing when the scrape misses a metric that has no written reason in docker-compose/metrics/expected-absent.json. Releases before 25.3 cannot turn on the features behind every metric, so for them the run warns that --strict does not apply and writes the output')
  .option('--inventory <path>', 'Source inventory from tools/metrics/extract_source.py. Adds the defining file to each metric in redpanda-metrics-<tag>.json, and the families the source registers that the scrape did not see')
  .option('--dataset-dir <dir>', 'Write redpanda-metrics-<tag>.json here instead of the output directory. In a docs repository, pass modules/reference/attachments, where the metric macros read it. Used only when --tag is a release tag such as v26.2.7')
  .action((options) => {
    verifyMetricsDependencies()

    if (options.tag && options.branch) {
      console.error('Error: Cannot specify both --tag and --branch')
      process.exit(1)
    }

    for (const [flag, value] of [['--ready-timeout', options.readyTimeout], ['--settle-timeout', options.settleTimeout]]) {
      if (value !== undefined && !/^[0-9]+$/.test(String(value))) {
        console.error(`Error: ${flag} must be a whole number of seconds, got "${value}"`)
        process.exit(1)
      }
    }

    const newTag = options.tag || options.branch || 'dev'
    const oldTag = options.diff

    // The generator checks the file's shape only, so check it against its
    // schema before a cluster starts: the schema next to the file (a docs
    // repo's docs-data/), else this package's copy.
    if (options.overrides) {
      const { validateMetricOverrides } = require('../tools/metrics/validate-overrides')
      const problems = validateMetricOverrides(path.resolve(options.overrides))
      if (problems.length) {
        console.error(`Error: ${options.overrides} does not match metric-overrides.schema.json:\n${problems.map((p) => `  ${p}`).join('\n')}`)
        process.exit(1)
      }
    }

    // The generator refuses to retire overrides without a source inventory.
    // Say so before a cluster starts, not after it has settled.
    if (options.retireOverrides && !options.sourceRepo && !options.inventory &&
        !process.env.METRICS_SOURCE_REPO && !process.env.METRICS_INVENTORY) {
      console.error('Error: --retire-overrides needs --source-repo or --inventory')
      process.exit(1)
    }

    const generatorArgs = []
    if (options.writePages) generatorArgs.push('--write-pages')
    if (options.skipPages) generatorArgs.push('--skip-pages')
    // Only flags the user passed override the environment, so CI can set the knobs there.
    const timing = {}
    if (options.readyTimeout !== undefined) timing.CLUSTER_READY_TIMEOUT = String(options.readyTimeout)
    if (options.settleTimeout !== undefined) timing.METRICS_SETTLE_MAX = String(options.settleTimeout)
    if (options.sourceRepo) timing.METRICS_SOURCE_REPO = path.resolve(options.sourceRepo)
    if (options.strict) timing.METRICS_STRICT = '1'

    if (oldTag) {
      const oldDir = path.join('autogenerated', oldTag, 'metrics')
      if (!fs.existsSync(oldDir)) {
        console.log(`Generating metrics docs for old tag ${oldTag}…`)
        // The old side always goes to autogenerated/<oldTag>/metrics so diffDirs can find it.
        // It is only the diff's baseline and gets no overrides, so --strict is
        // left to the new tag: the baseline would fail on gaps the overrides cover.
        // Set it to 0, not unset, so a METRICS_STRICT=1 in the caller's environment
        // does not reach the baseline either.
        runClusterDocs('metrics', oldTag, options, generatorArgs, { ...timing, METRICS_STRICT: '0' })
      }
    }

    console.log(`Generating metrics docs for new tag ${newTag}…`)
    const newArgs = options.outputDir
      ? [...generatorArgs, '--output-dir', path.resolve(options.outputDir)]
      : [...generatorArgs]
    if (options.datasetDir) newArgs.push('--dataset-dir', path.resolve(options.datasetDir))
    if (options.overrides) newArgs.push('--overrides', path.resolve(options.overrides))
    if (options.retireOverrides) newArgs.push('--retire-overrides')
    // An inventory file describes one ref, so only the new tag's run gets it.
    // --source-repo is shared, because the script reads the source at each tag.
    const newTiming = options.inventory && !options.sourceRepo
      ? { ...timing, METRICS_INVENTORY: path.resolve(options.inventory) }
      : timing
    // The generator rewrites the overrides file as its last step. Keep what it
    // had, so a run that fails the schema check below leaves it as it was.
    const overridesBefore = options.overrides && options.retireOverrides
      ? fs.readFileSync(path.resolve(options.overrides))
      : null
    runClusterDocs('metrics', newTag, options, newArgs, newTiming)

    // The generator cannot validate its own output (it is a Python script
    // with no dependencies), so check it here against the schemas. A file
    // that does not match is deleted and the run fails.
    const { validateMetricsOutput } = require('../tools/metrics/validate-output')
    const checkedOutput = validateMetricsOutput({
      tag: newTag,
      outputDir: options.outputDir ? path.resolve(options.outputDir) : path.join('autogenerated', newTag, 'metrics'),
      datasetDir: options.datasetDir ? path.resolve(options.datasetDir) : undefined
    })
    if (checkedOutput.failures.length) {
      for (const { file, problems } of checkedOutput.failures) {
        console.error(`❌ ${file} does not match its schema and was deleted:`)
        for (const problem of problems) console.error(`   ${problem}`)
      }
      if (overridesBefore) {
        fs.writeFileSync(path.resolve(options.overrides), overridesBefore)
        console.error(`${options.overrides} was put back as it was before the run.`)
      }
      console.error('The generator and the schema in docs-data/ disagree. Fix the one that is wrong; see tools/metrics/README.adoc for when the schema version changes.')
      process.exit(1)
    }
    if (checkedOutput.checked.length) console.log(`✅ ${checkedOutput.checked.length} output file(s) match their schemas`)

    if (oldTag) {
      if (options.outputDir) {
        diffDirs('metrics', oldTag, newTag, path.join('autogenerated', oldTag, 'metrics'), path.resolve(options.outputDir), { cleanup: false })
      } else {
        diffDirs('metrics', oldTag, newTag)
      }
    }

    process.exit(0)
  })

/**
 * generate rpcn-connector-docs
 *
 * @description
 * Generates complete reference documentation for Redpanda Connect (formerly Benthos) connectors,
 * processors, and components. Parses component templates and configuration schemas, reads
 * connector metadata from CSV, and generates AsciiDoc documentation for each component. Supports
 * diffing changes between versions and automatically updating what's new documentation. Can also
 * generate Bloblang function documentation.
 *
 * @why
 * Redpanda Connect has hundreds of connectors (inputs, outputs, processors) with complex
 * configuration schemas. Each component's documentation lives in its source code as struct
 * tags and comments. Manual documentation is impossible to maintain. This automation extracts
 * documentation directly from code, ensuring accuracy and completeness. The diff capability
 * automatically identifies new connectors and changed configurations for release notes.
 *
 * @example
 * # Basic: Generate all connector docs
 * npx doc-tools generate rpcn-connector-docs
 *
 * # Generate docs and automatically update what's new page
 * npx doc-tools generate rpcn-connector-docs --update-whats-new
 *
 * # Include Bloblang function documentation
 * npx doc-tools generate rpcn-connector-docs --include-bloblang
 *
 * # Fetch latest connector data using rpk
 * npx doc-tools generate rpcn-connector-docs --fetch-connectors
 *
 * # Full workflow with diff and what's new update
 * npx doc-tools generate rpcn-connector-docs \
 *   --update-whats-new \
 *   --include-bloblang
 *
 * @requirements
 * - rpk and rpk connect must be installed
 * - Internet connection for fetching connector data
 * - Node.js for parsing and generation
 */
automation
  .command('rpcn-connector-docs')
  .description('Generate RPCN connector docs and diff changes since the last version')
  .option('-d, --data-dir <path>', 'Directory where versioned connect JSON files live', path.resolve(process.cwd(), 'docs-data'))
  .option('--old-data <path>', 'Optional override for old data file (for diff)')
  .option('--update-whats-new', 'Update whats-new.adoc with new section from diff JSON')
  .option('-f, --fetch-connectors', 'Fetch latest connector data using rpk')
  .option('--connect-version <version>', 'Connect version to fetch (requires --fetch-connectors)')
  .option('-m, --draft-missing', 'Generate full-doc drafts for connectors missing in output')
  .option('--template-main <path>', 'Main Handlebars template', path.resolve(__dirname, '../tools/redpanda-connect/templates/connector.hbs'))
  .option('--template-intro <path>', 'Intro section partial template', path.resolve(__dirname, '../tools/redpanda-connect/templates/intro.hbs'))
  .option('--template-fields <path>', 'Fields section partial template', path.resolve(__dirname, '../tools/redpanda-connect/templates/fields-partials.hbs'))
  .option('--template-examples <path>', 'Examples section partial template', path.resolve(__dirname, '../tools/redpanda-connect/templates/examples-partials.hbs'))
  .option('--template-metadata <path>', 'Metadata section partial template', path.resolve(__dirname, '../tools/redpanda-connect/templates/metadata-partials.hbs'))
  .option('--template-description <path>', 'Description section partial template', path.resolve(__dirname, '../tools/redpanda-connect/templates/descriptions-partials.hbs'))
  .option('--template-bloblang <path>', 'Custom Handlebars template for bloblang function/method partials')
  .option('--overrides <path>', 'Optional JSON file of description overrides to merge into the generated output. Nothing is merged unless you pass it. Connector descriptions come from the connect and benthos component specs, so fix wrong text there')
  .option('--include-bloblang', 'Include Bloblang functions and methods in generation')
  .option('--no-partials', 'Skip the generated partials, config snippets, and Bloblang reference because the connect repo publishes them. What\'s new, diffs, drafts, nav, and the version bump still run')
  .option('--prune-orphaned-descriptions', 'Allow the description-partial orphan sweep to blank more than 10% of the tree. Only use this when the connector dataset is confirmed complete: an incomplete dataset looks identical to a mass upstream deletion and the sweep blanks published content')
  .option('--cloud-version <version>', 'Cloud binary version (default: auto-detect latest)')
  .option('--cgo-version <version>', 'cgo binary version (default: same as cloud-version)')
  .option('--skip-intermediate', 'Skip intermediate release processing (legacy mode - only compare latest vs last documented)')
  .option('--from-version <version>', 'Override starting version instead of using antora.yml (useful for backfilling)')
  .action(async (options) => {
    requireTool('rpk', {
      versionFlag: '--version',
      help: 'rpk is not installed. Install rpk: https://docs.redpanda.com/current/get-started/rpk-install/'
    })

    requireTool('rpk connect', {
      versionFlag: '--version',
      help: 'rpk connect is not installed. Run rpk connect install before continuing.'
    })

    const { handleRpcnConnectorDocs } = require('../tools/redpanda-connect/rpcn-connector-docs-handler.js')
    await handleRpcnConnectorDocs(options)
  })

/**
 * generate migrate-rpcn-descriptions
 *
 * @description
 * One-time migration that rewires published connector reference pages onto the
 * regenerated description partial: the header `:description:` becomes
 * `include::...[tag=meta]` and the frozen intro prose becomes
 * `include::...[tag=body]`. Afterwards `generate rpcn-connector-docs` keeps
 * both fresh on every run.
 *
 * @why
 * Connector pages are one-time first drafts, so their summary, "Introduced in
 * version" line and description prose never change again even when the
 * connector does. The body rewire is guarded: a page whose intro carries
 * anything the partial does not reproduce is reported and left for a human,
 * because rewriting it would delete published content.
 *
 * @example
 * # Dry run (default): report the pages that would change
 * npx doc-tools generate migrate-rpcn-descriptions
 *
 * # Apply the migration
 * npx doc-tools generate migrate-rpcn-descriptions --write
 *
 * # Rewire page headers only, leaving the body prose alone
 * npx doc-tools generate migrate-rpcn-descriptions --write --skip-body
 */
automation
  .command('migrate-rpcn-descriptions')
  .description('One-time migration of frozen connector summaries and description prose onto the regenerated description partial. Dry run unless --write is given.')
  .option('--write', 'Apply changes (default is a dry run that only reports)')
  .option('--skip-body', 'Rewire page headers only, leaving the frozen intro prose in the page')
  .action((options) => {
    const { migrateDescriptionsToPartials } = require('../tools/redpanda-connect/migrate-descriptions-to-partials.js')
    migrateDescriptionsToPartials({ write: Boolean(options.write), skipBody: Boolean(options.skipBody) })
  })

/**
 * generate migrate-rpcn-metadata
 *
 * @description
 * One-time migration that moves inline `== Metadata` blocks out of connector
 * reference pages (modules/components/pages/<type>/<name>.adoc) and into
 * regenerated partials (modules/components/partials/metadata/<type>/<name>.adoc),
 * replacing the inline block in the page with an include directive. Afterwards
 * `generate rpcn-connector-docs` keeps the partial in sync with the connector's
 * upstream description on every run.
 *
 * @why
 * Metadata documented inline in the main page is never refreshed by normal
 * regeneration, so it drifts from the source. Extracting it into a partial makes
 * it flow through automatically, matching the fields and examples partials.
 *
 * @example
 * # Dry run (default): report the pages that would change
 * npx doc-tools generate migrate-rpcn-metadata
 *
 * # Apply the migration
 * npx doc-tools generate migrate-rpcn-metadata --write
 */
automation
  .command('migrate-rpcn-metadata')
  .description('One-time migration of inline connector == Metadata blocks into regenerated partials. Dry run unless --write is given.')
  .option('--write', 'Apply changes (default is a dry run that only reports)')
  .action((options) => {
    const { migrateMetadataToPartials } = require('../tools/redpanda-connect/migrate-metadata-to-partials.js')
    migrateMetadataToPartials({ write: Boolean(options.write) })
  })

/**
 * @description One-time migration of plain-backtick property mentions to the
 * prop: inline macro, so property tooltips become opt-in. Only names that
 * exist in the published property reference JSON AND contain a separator
 * (_ or .) are converted. Separator-free names such as admin, brokers, rack,
 * retries, and superusers are the ambiguous words that motivated opt-in
 * marking, so they are always left for a human. Dry run unless --write is given.
 *
 * @example
 * # Preview the conversion from a docs repo checkout
 * npx doc-tools generate migrate-property-refs --properties modules/reference/attachments/redpanda-properties-v26.2.1.json
 *
 * # Apply it
 * npx doc-tools generate migrate-property-refs --properties modules/reference/attachments/redpanda-properties-v26.2.1.json --write
 */
automation
  .command('migrate-property-refs')
  .description('One-time migration of `property_name` prose mentions to prop:property_name[] macros. Dry run unless --write is given.')
  .requiredOption('--properties <path>', 'Path to the published redpanda-properties JSON to validate names against')
  .option('--docs-dir <path>', 'Docs repo root containing modules/', '.')
  .option('--config-refs', 'Also convert config_ref macro calls to prop macro calls')
  .option('--write', 'Apply changes (default is a dry run that only reports)')
  .action((options) => {
    const { migrate } = require('../tools/migrate-property-refs.js')
    const propertiesJson = JSON.parse(fs.readFileSync(path.resolve(options.properties), 'utf8'))
    const result = migrate({
      docsDir: path.resolve(options.docsDir),
      propertiesJson,
      write: Boolean(options.write),
      configRefs: Boolean(options.configRefs),
    })
    result.changed
      .sort((a, b) => b.count - a.count)
      .forEach(({ file, count }) => console.log(`${String(count).padStart(4)}  ${file}`))
    console.log(`\n${options.write ? 'Converted' : 'Would convert'} ${result.conversions} mention(s) across ${result.changed.length} of ${result.files} files.`)
    console.log(`Left alone (ambiguous, no separator): ${result.ambiguous.join(', ')}`)
    if (result.skippedConfigRefs && result.skippedConfigRefs.length) {
      console.log(`config_ref calls left alone (names not in the published JSON): ${result.skippedConfigRefs.join(', ')}`)
    }
    if (!options.write && result.conversions) console.log('Re-run with --write to apply.')
  })

/**
 * @description Report hand-written property values in prose ("defaults to
 * 128 MiB", "the minimum is 1 minute") next to a property mention, check each
 * against the property data for the repo's own version (selected exactly as
 * the prop: macro selects it), and propose a propval: replacement. Mismatches
 * are likely doc errors. Also reads example command output in listing
 * blocks (rpk topic describe, rpk cluster config get and export, Admin API
 * cluster_config, kafka-configs --describe, Key/Value/Source records) and
 * reports a row that asserts the default, such as SOURCE DEFAULT_CONFIG, but
 * shows another value as stale example output, listed apart from prose
 * findings. Dry run by default, writing a JSON and a Markdown report; --write
 * applies only exact matches stated in the same sentence as their property,
 * never a mismatch, a table cell or example output. Skips prose inside code
 * blocks and generated content. `check-reference-values` runs these property
 * checks together with rpk and Connect checks, and can fail CI.
 *
 * @example
 * # Report on a docs checkout
 * npx doc-tools generate migrate-property-values --docs-dir . --report-dir ./propval-report
 *
 * # Report on cloud-docs, which borrows the self-managed docs' property data
 * npx doc-tools generate migrate-property-values --docs-dir ../cloud-docs --lender ../docs
 *
 * # Apply the auto-safe exact matches
 * npx doc-tools generate migrate-property-values --docs-dir . --write
 */
automation
  .command('migrate-property-values')
  .description('Report hand-written property values in prose and in example command output, check them against the property data, and propose propval: macros. Dry run unless --write is given; --write applies exact same-sentence prose matches only, never example output.')
  .option('--docs-dir <path>', 'Docs repo root containing antora.yml and modules/', '.')
  .option('--lender <path...>', 'Other component checkouts whose property data the repo borrows (cloud-docs borrows the docs repo\'s)')
  .option('--report-dir <path>', 'Where to write property-values-report.json and property-values-report.md', '.')
  .option('--write', 'Replace exact, same-sentence matches with propval: macros (mismatches are never rewritten)')
  .action((options) => {
    const { scanRepo, renderMarkdown } = require('../tools/migrate-property-values.js')
    const result = scanRepo({
      docsDir: path.resolve(options.docsDir),
      lenderDirs: (options.lender || []).map((dir) => path.resolve(dir)),
      write: Boolean(options.write),
    })
    if (result.error) {
      console.error(`Error: ${result.error}`)
      process.exit(1)
    }
    result.label = `${result.component}@${result.version || 'unversioned'}`
    const reportDir = path.resolve(options.reportDir)
    fs.mkdirSync(reportDir, { recursive: true })
    fs.writeFileSync(path.join(reportDir, 'property-values-report.json'), JSON.stringify(result, null, 2) + '\n')
    fs.writeFileSync(path.join(reportDir, 'property-values-report.md'), renderMarkdown([result]))
    const { counts } = result
    console.log(`Checked against ${result.dataset} (${result.surface}).`)
    console.log(`${result.findings.length} value statement(s) in ${result.files} files: ${counts.mismatch} mismatch, ${counts.unset} unset, ${counts.exact} exact (${counts.autoSafe} auto-safe), ${counts.equivalent} equivalent, ${counts.unverifiable} unverifiable.`)
    for (const f of result.findings.filter((x) => x.status === 'mismatch')) {
      console.log(`  MISMATCH ${f.file}:${f.line} ${f.property} ${f.field}: written ${f.written}, data ${f.dataValue}`)
    }
    for (const f of result.findings.filter((x) => x.status === 'unset')) {
      console.log(`  UNSET ${f.file}:${f.line} ${f.property} ${f.field}: ${f.note}`)
    }
    const examples = result.findings.filter((x) => x.status === 'example-output')
    console.log(`${examples.length} value(s) in example output: ${counts.exampleStale} stale, ${examples.filter((x) => x.verdict === 'matches').length} matching, ${examples.filter((x) => x.verdict === 'unverifiable').length} unverifiable (never written).`)
    for (const f of examples.filter((x) => x.verdict === 'stale')) {
      console.log(`  EXAMPLE ${f.file}:${f.line} ${f.property}${f.clusterProperty ? ` (${f.clusterProperty})` : ''}: shown ${f.written}${f.source ? ` ${f.source}` : ''}, default ${f.dataRaw || f.dataValue}`)
    }
    if (options.write) console.log(`Replaced auto-safe exact matches in ${result.changedFiles} file(s).`)
    else if (counts.autoSafe) console.log('Re-run with --write to replace the auto-safe exact matches.')
    console.log(`Report: ${path.join(reportDir, 'property-values-report.md')}`)
  })

/**
 * generate property-docs
 *
 * @description
 * Generates comprehensive reference documentation for Redpanda cluster and topic configuration
 * properties. Clones the Redpanda repository at a specified version, runs a Python extractor
 * to parse C++ configuration code, and outputs JSON data files with all property metadata
 * (descriptions, types, defaults, constraints). Optionally generates consolidated AsciiDoc
 * partials for direct inclusion in documentation sites.
 *
 * @why
 * Property definitions in the C++ source code are the single source of truth for Redpanda
 * configuration. Manual documentation becomes outdated quickly. This automation ensures docs
 * stay perfectly in sync with implementation by extracting properties directly from code,
 * including type information, default values, and constraints that would be error-prone to
 * maintain manually.
 *
 * @example
 * # Basic: Extract properties to JSON only (default)
 * npx doc-tools generate property-docs --tag v25.3.1
 *
 * # Generate AsciiDoc partials for documentation site
 * npx doc-tools generate property-docs --tag v25.3.1 --generate-partials
 *
 * # Include Cloud support tags (requires GitHub token)
 * export GITHUB_TOKEN=ghp_xxx
 * npx doc-tools generate property-docs \
 *   --tag v25.3.1 \
 *   --generate-partials \
 *   --cloud-support
 *
 * # Compare properties between versions
 * npx doc-tools generate property-docs \
 *   --tag v25.3.1 \
 *   --diff v25.2.1
 *
 * # Use custom output directory
 * npx doc-tools generate property-docs \
 *   --tag v25.3.1 \
 *   --output-dir docs/modules/reference
 *
 * # Full workflow: document new release
 * VERSION=$(npx doc-tools get-redpanda-version)
 * npx doc-tools generate property-docs \
 *   --tag $VERSION \
 *   --generate-partials \
 *   --cloud-support
 *
 * @requirements
 * - Python 3.9 or higher
 * - Git
 * - A GitHub token (resolved from GIT_CREDENTIALS, REDPANDA_GITHUB_TOKEN, ACTIONS_BOT_TOKEN, GITHUB_TOKEN, VBOT_GITHUB_API_TOKEN, or GH_TOKEN, in that priority order) with
 *   access to redpanda-data/streaming-enterprise, which is private
 * - Internet connection to clone the streaming-enterprise repository
 * - For --cloud-support: GitHub token with repo permissions (same resolution chain)
 * - For --cloud-support: Python packages pyyaml and requests
 */
automation
  .command('property-docs')
  .description(
    'Generate JSON and consolidated AsciiDoc partials for Redpanda configuration properties. ' +
    'Defaults to branch "dev" if neither --tag nor --branch is specified.'
  )
  .option('-t, --tag <tag>', 'Git tag for released content (GA/beta)')
  .option('-b, --branch <branch>', 'Branch name for in-progress content')
  .option('--diff <oldTag>', 'Diff properties against <oldTag> and restore removed deprecated properties. Recommended for accurate output; falls back to latest-redpanda-tag from antora.yml if not specified')
  .option('--regenerate-old-baseline', 'Re-extract the --diff tag from source instead of using the committed attachments/redpanda-properties-<oldTag>.json baseline')
  .option('--overrides <path>', 'Optional JSON file with property description overrides', 'docs-data/property-overrides.json')
  .option('--output-dir <dir>', 'Where to write all generated files', 'modules/reference')
  .option('--cloud-support', 'Add AsciiDoc tags to generated property docs to indicate which ones are supported in Redpanda Cloud. This data is fetched from the cloudv2 repository so requires a GitHub token with repo permissions. The token is resolved from GIT_CREDENTIALS, REDPANDA_GITHUB_TOKEN, ACTIONS_BOT_TOKEN, GITHUB_TOKEN, VBOT_GITHUB_API_TOKEN, or GH_TOKEN, in that priority order', true)
  .option('--no-cloud-support', 'Skip Cloud support tags, and the cloudv2 repository access they need. A GitHub token is still required either way: the extractor clones the private streaming-enterprise repo to read the source')
  .option('--skip-rp-util', 'Keep cluster/broker scope Tree-sitter-only, skipping the rp_util merge step (default: use rp_util when available, falling back to Tree-sitter-only data if its schema cannot be obtained)')
  .option('--template-property <path>', 'Custom Handlebars template for individual property sections')
  .option('--template-topic-property <path>', 'Custom Handlebars template for topic property sections')
  .option('--template-topic-property-mappings <path>', 'Custom Handlebars template for topic property mappings table')
  .option('--template-deprecated <path>', 'Custom Handlebars template for deprecated properties page')
  .option('--template-deprecated-property <path>', 'Custom Handlebars template for individual deprecated property sections')
  .option('--generate-partials', 'Generate consolidated property partials')
  .option('--partials-dir <path>', 'Directory for property partials (relative to output-dir)', 'partials')
  .action((options) => {
    verifyPropertyDependencies()

    if (options.tag && options.branch) {
      console.error('Error: Cannot specify both --tag and --branch')
      process.exit(1)
    }

    const newTag = options.tag || options.branch || 'dev'

    // Resolved once, via the same priority chain every other GitHub-fetching
    // command in this CLI already uses (cli-utils/github-token.js) --
    // notably GIT_CREDENTIALS, which is the token Antora/Netlify builds
    // actually populate, and which the Makefile's own narrower shell
    // fallback (REDPANDA_GITHUB_TOKEN/GITHUB_TOKEN/GH_TOKEN only) can't see.
    // Passed through as GH_TOKEN so the Makefile's clone step picks up
    // whatever this resolved, private-repo access included, without having
    // to duplicate the GIT_CREDENTIALS parsing logic in shell.
    const { getGitHubToken } = require('../cli-utils/github-token')
    const githubToken = getGitHubToken()

    // A token is required whether or not Cloud metadata is: the extractor
    // clones the private streaming-enterprise repo to read the source either
    // way. --no-cloud-support only drops the extra cloudv2 read, so it is not
    // a remedy for having no token, and pointing at it as one sent people
    // into a run that got as far as the Makefile's clone step and died there.
    if (!githubToken) {
      console.error('Error: Generating property docs requires a GitHub token')
      console.error('   The extractor reads Redpanda source from the private')
      console.error('   redpanda-data/streaming-enterprise repository.')
      console.error('   Set GH_TOKEN, REDPANDA_GITHUB_TOKEN, or GITHUB_TOKEN to a token with access.')
      if (options.cloudSupport) {
        console.error('   Cloud support tags (on by default) additionally read the cloudv2 repository;')
        console.error('   --no-cloud-support skips those, but not the token requirement above.')
      }
      process.exit(1)
    }
    if (options.cloudSupport) {
      console.log('Done: GitHub token validated for source and cloudv2 access')
    }

    let oldTag = options.diff

    if (!oldTag) {
      oldTag = getAntoraValue('asciidoc.attributes.latest-redpanda-tag')
      if (oldTag) {
        console.log(`Using latest-redpanda-tag from Antora attributes for --diff: ${oldTag}`)
      }
    }

    if (!oldTag) {
      console.warn('Warning: No previous version specified (--diff) and no latest-redpanda-tag found in Antora attributes.')
      console.warn('   Deprecated properties that were removed from source (v26.1+) will not be detected.')
      console.warn('   For accurate output, specify --diff <previous-tag> or set latest-redpanda-tag in antora.yml.')
    }

    const overridesPath = options.overrides
    const outputDir = options.outputDir
    const cwd = path.resolve(__dirname, '../tools/property-extractor')

    const make = (tag, overrides, templates = {}, outDir = 'modules/reference/', { skipPartials = false } = {}) => {
      console.log(`Building property docs for ${tag}…`)
      const args = ['build', `TAG=${tag}`]
      const env = { ...process.env }
      if (githubToken) env.GH_TOKEN = githubToken
      if (overrides) env.OVERRIDES = path.resolve(overrides)
      if (options.cloudSupport) env.CLOUD_SUPPORT = '1'
      if (options.skipRpUtil) env.SKIP_RP_UTIL = '1'
      if (templates.property) env.TEMPLATE_PROPERTY = path.resolve(templates.property)
      if (templates.topicProperty) env.TEMPLATE_TOPIC_PROPERTY = path.resolve(templates.topicProperty)
      if (templates.topicPropertyMappings) env.TEMPLATE_TOPIC_PROPERTY_MAPPINGS = path.resolve(templates.topicPropertyMappings)
      if (templates.deprecated) env.TEMPLATE_DEPRECATED = path.resolve(templates.deprecated)
      if (templates.deprecatedProperty) env.TEMPLATE_DEPRECATED_PROPERTY = path.resolve(templates.deprecatedProperty)
      env.OUTPUT_JSON_DIR = path.resolve(outDir, 'attachments')
      env.OUTPUT_AUTOGENERATED_DIR = path.resolve(outDir)
      if (options.generatePartials && !skipPartials) {
        env.GENERATE_PARTIALS = '1'
        env.OUTPUT_PARTIALS_DIR = path.resolve(outDir, options.partialsDir || 'partials')
      }
      const r = spawnSync('make', args, { cwd, stdio: 'inherit', env })
      if (r.error) {
        console.error(`Error: ${r.error.message}`)
        process.exit(1)
      }
      if (r.status !== 0) process.exit(r.status)
    }

    const templates = {
      property: options.templateProperty,
      topicProperty: options.templateTopicProperty,
      topicPropertyMappings: options.templateTopicPropertyMappings,
      deprecated: options.templateDeprecated,
      deprecatedProperty: options.templateDeprecatedProperty
    }

    const tagsAreSame = oldTag && newTag && oldTag === newTag
    const needsDiff = oldTag && !tagsAreSame

    // Phase 1: Extract JSON from C++ source.
    // When a diff is needed, skip AsciiDoc generation during extraction so we
    // can merge removed deprecated properties first and generate only once.
    if (needsDiff) {
      const { useCommitted, baselinePath } = resolveDiffBaseline(outputDir, oldTag, options.regenerateOldBaseline)
      if (useCommitted) {
        console.log(`Using committed baseline for ${oldTag}: ${baselinePath}`)
        console.log('   Pass --regenerate-old-baseline to rebuild it from source instead.')
      } else {
        make(oldTag, overridesPath, templates, outputDir, { skipPartials: true })
      }
      make(newTag, overridesPath, templates, outputDir, { skipPartials: true })
    } else {
      make(newTag, overridesPath, templates, outputDir)
    }

    // Phase 2: Compare old vs new and merge removed deprecated properties into
    // the new JSON so they appear in the generated documentation.
    if (needsDiff) {
      const diffOutputDir = overridesPath ? path.dirname(path.resolve(overridesPath)) : outputDir
      try {
        generatePropertyComparisonReport(oldTag, newTag, diffOutputDir)
      } catch (err) {
        // A missing baseline only warns inside generatePropertyComparisonReport.
        // Reaching this catch means both inputs existed and the comparison
        // itself failed, so fail the run: continuing would silently drop
        // removed-deprecated restoration and "Introduced in" version stamping.
        console.error(`Error: Property comparison failed: ${err.message}`)
        process.exit(1)
      }

      try {
        const diffReportPath = path.join(diffOutputDir, `redpanda-property-changes-${oldTag}-to-${newTag}.json`)
        if (fs.existsSync(diffReportPath)) {
          const diffData = JSON.parse(fs.readFileSync(diffReportPath, 'utf8'))
          const { printPRSummary } = require('../tools/property-extractor/pr-summary-formatter')
          printPRSummary(diffData)

          if (overridesPath && fs.existsSync(overridesPath)) {
            updatePropertyOverridesWithVersion(overridesPath, diffData, newTag)
            // The overrides were baked into the extracted JSON during Phase 1,
            // before the stamp above existed. Stamp the JSON too, so the
            // AsciiDoc generated in Phase 3 shows "Introduced in" for
            // properties new in this release instead of one release late.
            const extractedJsonPath = path.resolve(outputDir, 'attachments', `redpanda-properties-${newTag}.json`)
            updatePropertiesJsonWithVersion(extractedJsonPath, diffData, newTag)
            // Repair anchors HERE, in Phase 2, so the attachment the docs UI
            // reads and the partials Phase 3 renders come from the same
            // corrected text. Normalizing only in Phase 3 left the two
            // disagreeing: the partials linked <<flush-bytes>> while the
            // published attachment still said <<flushbytes>>.
            repairPropertyAnchorsInJson(extractedJsonPath)
          }
        }
      } catch (err) {
        // The diff report exists but could not be read or applied. Fail the
        // run rather than shipping docs that are missing removed-deprecated
        // restoration or version stamps.
        console.error(`Error: Failed to process the property diff report: ${err.message}`)
        process.exit(1)
      }

      cleanupOldDiffs(diffOutputDir)

      // Phase 3: Generate AsciiDoc once from the complete JSON (includes merged deprecated properties)
      if (options.generatePartials) {
        const updatedJsonPath = path.resolve(outputDir, 'attachments', `redpanda-properties-${newTag}.json`)
        if (fs.existsSync(updatedJsonPath)) {
          process.env.GENERATE_PARTIALS = '1'
          process.env.OUTPUT_PARTIALS_DIR = path.resolve(outputDir, options.partialsDir || 'partials')
          const { generateAllDocs } = require('../tools/property-extractor/generate-handlebars-docs')
          console.log('Generating AsciiDoc from complete property data…')
          generateAllDocs(updatedJsonPath, path.resolve(outputDir))
        }
      }
    }

    if (!options.diff && !tagsAreSame) {
      for (const name of setRedpandaTagAttributes(newTag)) {
        console.log(`Done: Updated Antora ${name} for ${newTag}`)
      }

      try {
        const jsonDir = path.resolve(outputDir, 'attachments')
        // Invariant: always retain the comparison pair this run actually used
        // (the current tag's JSON and the diff baseline's JSON) in addition to
        // the 2 newest versioned JSONs. A backport run can compare tags that
        // are not the 2 newest, and the next run's comparison needs its
        // baseline JSON to survive. Mirrors the retention in
        // tools/property-extractor/Makefile (generate-docs cleanup).
        const parseVersion = f => f.match(/^redpanda-properties-v([\d.]+)\.json$/)[1].split('.').map(Number)
        const byVersionDesc = (a, b) => {
          const [va, vb] = [parseVersion(a), parseVersion(b)]
          for (let i = 0; i < Math.max(va.length, vb.length); i++) {
            if ((vb[i] || 0) !== (va[i] || 0)) return (vb[i] || 0) - (va[i] || 0)
          }
          return 0
        }
        const propertyFiles = fs.readdirSync(jsonDir)
          .filter(f => /^redpanda-properties-v[\d.]+\.json$/.test(f))
          .sort(byVersionDesc)

        const filesToKeep = new Set(propertyFiles.slice(0, 2))
        for (const tag of [newTag, oldTag]) {
          if (tag) filesToKeep.add(`redpanda-properties-${tag}.json`)
        }
        const filesToDelete = propertyFiles.filter(f => !filesToKeep.has(f))

        if (filesToDelete.length > 0) {
          console.log('🧹 Cleaning up old property JSON files (keeping the 2 newest plus the comparison pair)...')
          filesToDelete.forEach(file => {
            fs.unlinkSync(path.join(jsonDir, file))
            console.log(`   Deleted: ${file}`)
          })
        }
      } catch (err) {
        console.warn(`Warning: Failed to cleanup old property JSON files: ${err.message}`)
      }
    }

    process.exit(0)
  })

/**
 * generate rpk-docs
 *
 * @description
 * Generates comprehensive CLI reference documentation for rpk (Redpanda Keeper).
 * Clones the Redpanda source from streaming-enterprise (private), builds rpk
 * with Go, and parses `rpk --print-tree` JSON output. Detects Linux-only
 * commands by analyzing Go build tags in the source code.
 *
 * Key features:
 * - Clones source from GitHub (sparse checkout for speed)
 * - Builds rpk from source using Go
 * - Parses Go build tags to detect Linux-only commands
 * - Automatically includes rpk plugins (connect, ai, check, etc.)
 * - Supports overrides.json for description improvements
 * - Generates versioned JSON files for downstream consumers (tooltips, etc.)
 * - Generates diffs between versions for release notes
 * - Converts docs.redpanda.com URLs in rpk help text into xrefs
 *
 * Links: rpk help text links to docs.redpanda.com with absolute URLs. When the
 * command runs inside a docs checkout (or is given --docs-root), every URL that
 * matches a page of that checkout, directly or through a page alias, is
 * rewritten as an xref before the page is written, so the committed pages keep
 * one link form across regenerations. URLs that point at another component
 * (Redpanda Connect, for example) are converted only when that component's
 * checkout is passed with --lender; they then become component-qualified xrefs
 * such as xref:connect:guides:bloblang/about.adoc[]. Every URL left as written
 * is listed in the output and in the validation report, with the reason.
 *
 * @why
 * Building from source provides accurate platform detection by analyzing Go build tags
 * (//go:build linux) rather than comparing binaries. This is faster and more reliable.
 *
 * @example
 * # Generate docs for a specific version
 * npx doc-tools generate rpk-docs --ref v26.2.0
 *
 * # Generate docs for latest development branch
 * npx doc-tools generate rpk-docs --ref dev
 *
 * # Auto-detect local redpanda checkout (if available)
 * npx doc-tools generate rpk-docs
 *
 * # Generate with diff against previous version
 * npx doc-tools generate rpk-docs --ref v26.2.0 --diff v26.1.9
 *
 * # Use custom overrides file
 * npx doc-tools generate rpk-docs --ref dev --overrides custom-overrides.json
 *
 * # Check every generated description and write violations to a report
 * npx doc-tools generate rpk-docs --from-json docs-data/rpk-v26.2.2.json --check-output report.txt
 *
 * # Also convert links to Redpanda Connect pages (rp-connect-docs checked out beside docs)
 * npx doc-tools generate rpk-docs --from-json docs-data/rpk-v26.2.2.json --lender ../rp-connect-docs
 *
 * @requirements
 * - Go must be installed (https://go.dev/)
 * - Git must be installed (for cloning source)
 * - A GitHub token (resolved from GIT_CREDENTIALS, REDPANDA_GITHUB_TOKEN, ACTIONS_BOT_TOKEN, GITHUB_TOKEN, VBOT_GITHUB_API_TOKEN, or GH_TOKEN, in that priority order) with
 *   access to redpanda-data/streaming-enterprise, which is private (not
 *   needed when --from-source points at an existing local checkout)
 * - --plugin refreshes need none of the above when the snapshot's rpk_version
 *   is a published GA or RC tag: the rpk binary is downloaded from
 *   https://rpk.redpanda.com and checksum-verified. Go, Git and the token are
 *   only used as a fallback when the CDN has no build for that tag.
 * - To convert links: a docs checkout with Antora installed (npm install in
 *   redpanda-data/docs), plus a checkout of each --lender component
 */
automation
  .command('rpk-docs')
  .description('Generate rpk CLI documentation from source. Builds rpk and parses source for platform detection.')
  .option('-r, --ref <ref>', 'Git branch or tag to document (e.g., dev, v26.2.0). Clones from GitHub.')
  .option('--from-source <path>', 'Path to local rpk source (src/go/rpk directory)')
  .option('--from-json <path>', 'Regenerate docs from an existing versioned JSON file (skips building)')
  .option('--plugin <name>', 'Refresh a single rpk plugin\'s docs (ai, connect, k8s, check). Requires --from-json. Installs the plugin, splices its fresh subtree into the snapshot, and re-renders.')
  .option('--resave-snapshot', 'With --from-json, rewrite the snapshot tree with the current overrides applied. Writes only when the tree changes. A --plugin refresh already saves the snapshot, so the flag has no effect there.')
  .option('--plugin-version <version>', 'Plugin version to install and record (for example, 4.102.0). Defaults to the latest published version.')
  .option('--plugin-pin <name=version>', 'Pin a plugin version for the installs during full generation (repeatable, for example --plugin-pin k8s=26.3.1-beta.1). Required for pre-GA plugins with no promoted latest version.', (value, pins) => {
    const eq = value.indexOf('=')
    if (eq < 1 || eq === value.length - 1) {
      throw new Error(`Invalid --plugin-pin '${value}': expected <name>=<version>`)
    }
    pins[value.slice(0, eq)] = value.slice(eq + 1)
    return pins
  }, {})
  .option('--rpk-bin <path>', 'Path to an existing rpk binary for the plugin refresh (skips download/build)')
  .option('--overrides <path>', 'Path to overrides JSON file', 'docs-data/rpk-overrides.json')
  .option('--diff <oldVersion>', 'Generate diff against previous version')
  .option('--update-whats-new [path]', 'Update what\'s-new file with rpk changes from diff (default: modules/get-started/pages/release-notes/redpanda.adoc)')
  .option('--draft-missing', 'Generate draft pages for new commands')
  .option('--output-dir <dir>', 'Output directory for generated AsciiDoc', 'modules/reference/pages/rpk')
  .option('--cloud-secret-dir <dir>', 'Output directory for rpk cloud and rpk security secret commands (defaults to partials relative to output-dir)')
  .option('--data-dir <dir>', 'Directory for versioned JSON and diff files', 'docs-data')
  .option('--preserve-from <path>', 'Path to existing docs to preserve cloud conditionals from')
  .option('--print-summary', 'Print PR summary (for GitHub Actions)')
  .option('--summary-file <path>', 'Write PR summary to file (for GitHub Actions)')
  .option('--show-info', 'Include info-level validation messages')
  .option('--check-output [report-file]', 'Check every generated command and flag description: the text matches its source and each code span covers a whole token. Exits 1 on any violation, and writes one line per violation to report-file when given')
  .option('--docs-root <dir>', 'Docs checkout whose pages docs.redpanda.com URLs are converted into xrefs against (default: the current repo when it holds antora.yml)')
  .option('--lender <path...>', 'Other component checkouts read into the same catalog, so URLs that point at their pages become component-qualified xrefs (for example ../rp-connect-docs)')
  .option('--target-branch <branch>', 'Docs branch the output is for. On beta, v/*, and v-WIP/* the rpk ai docs, which main owns, are left untouched. Defaults to GITHUB_BASE_REF, then the checked-out branch.')
  .action(async (options) => {
    try {
      const { handleRpkDocsGeneration } = require('../tools/rpk-docs/rpk-docs-handler.js')

      if (options.plugin && !options.fromJson) {
        console.error('Error: --plugin requires --from-json <snapshot>')
        console.error('A plugin refresh splices the fresh subtree into an existing committed snapshot.')
        process.exit(1)
      }

      if (options.resaveSnapshot && !options.fromJson) {
        console.error('Error: --resave-snapshot requires --from-json <snapshot>')
        console.error('It rewrites the merged tree of an existing committed snapshot.')
        process.exit(1)
      }

      // Handle --update-whats-new with optional path
      let whatsNewPath = null
      if (options.updateWhatsNew !== undefined) {
        // If true (flag without path), use default; if string, use that path
        whatsNewPath = typeof options.updateWhatsNew === 'string'
          ? options.updateWhatsNew
          : 'modules/get-started/pages/release-notes/redpanda.adoc'
      }

      const result = await handleRpkDocsGeneration({
        ref: options.ref,
        fromSource: options.fromSource,
        fromJson: options.fromJson,
        plugin: options.plugin,
        resaveSnapshot: options.resaveSnapshot,
        pluginVersion: options.pluginVersion,
        pluginPins: options.pluginPin,
        rpkBin: options.rpkBin,
        overrides: options.overrides,
        diff: options.diff,
        updateWhatsNew: whatsNewPath,
        draftMissing: options.draftMissing,
        outputDir: options.outputDir,
        cloudSecretDir: options.cloudSecretDir,
        dataDir: options.dataDir,
        preserveFrom: options.preserveFrom,
        printSummary: options.printSummary,
        showInfo: options.showInfo,
        checkOutput: options.checkOutput,
        docsRoot: options.docsRoot,
        lenders: (options.lender || []).map((dir) => path.resolve(dir)),
        targetBranch: options.targetBranch
      })

      if (result.success) {
        if (result.skipped) {
          console.log(`\n✓ Skipped: ${result.reason}`)
          process.exit(0)
        }
        console.log('\n✓ rpk documentation generated successfully')

        // Write PR summary to file if requested (useful for GitHub Actions)
        if (options.summaryFile && result.prSummary) {
          fs.writeFileSync(options.summaryFile, result.prSummary, 'utf8')
          console.log(`PR summary written to: ${options.summaryFile}`)
        }

        // Exit with warning if validation errors found
        if (result.validationResult?.summary?.totalErrors > 0) {
          console.error(`\n⚠ Validation found ${result.validationResult.summary.totalErrors} error(s)`)
          process.exit(1)
        }

        if (result.outputCheck && !result.outputCheck.passed) {
          console.error(`\n⚠ Output check found ${result.outputCheck.lines.length} problem(s)`)
          process.exit(1)
        }

        process.exit(0)
      } else {
        console.error('Error: Generation failed')
        process.exit(1)
      }
    } catch (err) {
      console.error(`Error: ${err.message}`)
      process.exit(1)
    }
  })

/**
 * generate rpk-env-partial
 *
 * @description
 * Generates the -X option -> RPK_* environment variable mapping table as an
 * AsciiDoc partial from rpk's own -X option data, so the table cannot drift
 * from the CLI. Prefers the structured x_options array in `rpk --print-tree`
 * (which carries the env var names rpk itself derives) and falls back to
 * parsing `-X list` text for rpk versions that predate it. Hidden -X options
 * appear in neither source, so they are excluded automatically.
 *
 * The table is sectioned by the API group rpk reports for each option, and is
 * a single flat table on rpk versions that report no groups.
 *
 * The main rpk-docs pipeline also writes this partial from the tree it
 * already holds; this standalone command is for targeted refreshes without
 * a full generation run.
 *
 * @example
 * # Generate for a release tag (sparse-clones redpanda, builds rpk with Go)
 * npx doc-tools generate rpk-env-partial --ref v26.2.1 --output modules/reference/partials/rpk-env-vars.adoc
 *
 * # Use a local source checkout (as-is, no checkout changes), an existing
 * # rpk binary, or a versioned tree snapshot (no clone or build at all)
 * npx doc-tools generate rpk-env-partial --from-source ~/redpanda --output modules/reference/partials/rpk-env-vars.adoc
 * npx doc-tools generate rpk-env-partial --rpk-bin "$(command -v rpk)" --output modules/reference/partials/rpk-env-vars.adoc
 * npx doc-tools generate rpk-env-partial --from-json docs-data/rpk-v26.2.1.json --output modules/reference/partials/rpk-env-vars.adoc
 */
automation
  .command('rpk-env-partial')
  .description('Generate the -X -> RPK_* env var mapping partial from rpk itself.')
  .option('-r, --ref <ref>', 'Git branch or tag to build rpk from (e.g., dev, v26.2.1). Clones from GitHub.')
  .option('--from-source <path>', 'Path to local rpk source (src/go/rpk directory)')
  .option('--rpk-bin <path>', 'Path to an existing rpk binary (skips clone and build)')
  .option('--from-json <path>', 'Versioned tree snapshot from docs-data (skips clone and build; requires a snapshot with x_options)')
  .option('--output <path>', 'Path to write the partial to', 'modules/reference/partials/rpk-env-vars.adoc')
  .action((options) => {
    try {
      const { handleXEnvPartialGeneration } = require('../tools/rpk-docs/generate-x-env-partial.js')
      const result = handleXEnvPartialGeneration({
        ref: options.ref,
        fromSource: options.fromSource,
        rpkBin: options.rpkBin,
        fromJson: options.fromJson,
        output: options.output
      })
      console.log(`Wrote ${result.keyCount} -X option mappings to ${result.output} (source: ${result.source})`)
    } catch (err) {
      console.error(`Error: ${err.message}`)
      process.exit(1)
    }
  })

/**
 * generate rpk-plugin-stubs
 *
 * @description
 * Reconciles a consumer repo's single-source stub pages and nav section
 * against the rpk plugin partials generated in the docs repo. Run from the
 * consumer repo root (for example, adp-docs for rpk ai). Creates stubs for
 * new partials, deletes managed stubs whose partial is gone, rebuilds the
 * plugin's nav block, and proposes page aliases for likely renames. The
 * summary lists each new command group first, so a reviewer checks that
 * the feature is available before merging. Full reconcile, so it is
 * idempotent and heals pre-existing drift.
 */
automation
  .command('rpk-plugin-stubs')
  .description('Reconcile single-source stub pages and nav against the docs repo\'s rpk plugin partials. Run from the consumer repo root.')
  .option('--plugin <name>', 'rpk plugin command name', 'ai')
  .option('--docs-repo <owner/repo>', 'Docs repo that owns the partials', 'redpanda-data/docs')
  .option('--docs-ref <ref>', 'Branch or tag to read partials from', 'main')
  .option('--partials-dir <path>', 'Local partials directory (skips cloning the docs repo)')
  .option('--source-path <path>', 'Path in the docs repo to read from (default: modules/reference/partials/rpk-<plugin>; use modules/reference/pages/rpk/rpk-connect for page-family content)')
  .option('--stub-dir <path>', 'Stub pages directory in the consumer repo (default: modules/reference/pages/rpk/rpk-<plugin>)')
  .option('--nav-file <path>', 'Nav file whose plugin block is rebuilt', 'modules/ROOT/nav.adoc')
  .option('--include-prefix <prefix>', 'Antora resource prefix for stub includes. Default: inferred from an existing stub.')
  .option('--attribute <line>', 'Page attribute line added to new stubs (repeatable)', (value, acc) => { acc.push(value); return acc }, [])
  .option('--summary-file <path>', 'Write a markdown summary (for PR bodies)')
  .option('--dry-run', 'Report what would change without writing')
  .action(async (options) => {
    try {
      const {
        readPartialTitles, fetchPartialsDir, inferIncludePrefix, reconcileStubs
      } = require('../tools/rpk-docs/generate-plugin-stubs.js')

      const plugin = options.plugin
      const stubDir = options.stubDir || `modules/reference/pages/rpk/rpk-${plugin}`
      const partialsDir = options.partialsDir || fetchPartialsDir({
        docsRepo: options.docsRepo,
        docsRef: options.docsRef,
        plugin,
        sourcePath: options.sourcePath
      })

      const includePrefix = options.includePrefix || inferIncludePrefix(stubDir, plugin)
      if (!includePrefix) {
        console.error('Error: could not infer the include prefix (no existing stubs). Pass --include-prefix, for example: streaming:reference:partial$rpk-ai/')
        process.exit(1)
      }

      const partials = readPartialTitles(partialsDir)
      console.log(`Reconciling ${partials.length} partial(s) against ${stubDir}`)

      const result = reconcileStubs({
        partials,
        stubDir,
        navFile: options.navFile,
        plugin,
        includePrefix,
        ...(options.attribute.length > 0 ? { attributes: options.attribute } : {}),
        dryRun: options.dryRun
      })

      console.log(`  Created: ${result.created.length}, deleted: ${result.deleted.length}, nav updated: ${result.navUpdated}`)
      for (const f of result.created) console.log(`  + ${f}`)
      for (const f of result.deleted) console.log(`  - ${f}`)
      for (const f of result.keptNonStub) console.log(`  ! kept (not a managed stub): ${f}`)

      const lines = []
      lines.push(`## rpk ${plugin} stub reconciliation`)
      lines.push('')
      lines.push(`Reconciled against \`${options.partialsDir ? partialsDir : `${options.docsRepo}@${options.docsRef}`}\`.`)
      lines.push('')
      if (result.created.length + result.deleted.length === 0 && !result.navUpdated) {
        lines.push('No changes: stubs and nav already match the partials.')
      }
      if (result.newCommandGroups.length > 0) {
        lines.push('### New command groups: check availability before merging')
        lines.push('')
        lines.push('Confirm each feature is on in production before merging. If it is not, mark its pages Preview or hold this PR.')
        lines.push('')
        for (const g of result.newCommandGroups) {
          lines.push(`- \`${g.title}\` (${g.pages} ${g.pages === 1 ? 'page' : 'pages'}, starting at \`${g.file}\`)`)
        }
        lines.push('')
      }
      if (result.created.length > 0) {
        lines.push(`### New stubs (${result.created.length})`)
        lines.push('')
        result.created.forEach(f => lines.push(`- \`${f}\``))
        lines.push('')
      }
      if (result.deleted.length > 0) {
        lines.push(`### Deleted stubs (${result.deleted.length})`)
        lines.push('')
        result.deleted.forEach(f => lines.push(`- \`${f}\``))
        lines.push('')
      }
      if ((result.skippedAliasTargets || []).length > 0) {
        lines.push('### Skipped: names claimed as page aliases')
        lines.push('')
        lines.push('These partials exist upstream, but a page here already claims the name as a `:page-aliases:` target — creating the stub would make the Antora build fatal. Usually this means a rename alias exists while the upstream partial for the old name has not been cleaned up yet:')
        lines.push('')
        for (const t of result.skippedAliasTargets) {
          lines.push(`- \`${t.file}\` (claimed by \`${t.claimedBy}\`)`)
        }
        lines.push('')
      }
      const straightDeletions = result.deleted.filter(d => !result.renameCandidates.some(rc => rc.deleted === d))
      if (straightDeletions.length > 0) {
        lines.push('### Deletions with no rename partner')
        lines.push('')
        lines.push('These pages were removed with no successor detected. Their published URLs will 404 — consider adding a redirect or an alias on a related page:')
        lines.push('')
        straightDeletions.forEach(f => lines.push(`- \`${f}\``))
        lines.push('')
      }
      if (result.renameCandidates.length > 0) {
        lines.push('### Possible renames — reviewer decision needed')
        lines.push('')
        lines.push('These deleted/created pairs look like renames. If so, add `:page-aliases:` for the old page name to the new stub so published URLs keep working:')
        lines.push('')
        for (const rc of result.renameCandidates) {
          lines.push(`- \`${rc.deleted}\` → \`${rc.created}\`: add \`:page-aliases: reference:rpk/rpk-${plugin}/${rc.deleted}\` to the new stub`)
        }
        lines.push('')
      }
      if (result.keptNonStub.length > 0) {
        lines.push('### Kept (not managed stubs)')
        lines.push('')
        lines.push('These pages do not match the managed stub shape, so they were not touched:')
        lines.push('')
        result.keptNonStub.forEach(f => lines.push(`- \`${f}\``))
        lines.push('')
      }
      const summary = lines.join('\n')
      if (options.summaryFile) {
        fs.writeFileSync(options.summaryFile, summary, 'utf8')
        console.log(`Summary written to: ${options.summaryFile}`)
      }

      process.exit(0)
    } catch (err) {
      console.error(`Error: ${err.message}`)
      process.exit(1)
    }
  })



/**
 * generate helm-spec
 *
 * @description
 * Generates Helm chart reference documentation by parsing values.yaml files and README.md
 * documentation from Helm chart repositories. Supports both local chart directories and
 * GitHub URLs. Extracts all configuration options with their types, defaults, and descriptions,
 * and generates comprehensive AsciiDoc documentation. Can process single charts or entire
 * chart repositories with multiple charts.
 *
 * @why
 * Helm charts have complex configuration with hundreds of values. The values.yaml file and
 * chart README contain the configuration options, but they're not in a documentation-friendly
 * format. This automation parses the YAML structure and README documentation to generate
 * comprehensive reference documentation. Supporting both local and GitHub sources allows
 * documenting charts from any source without manual cloning.
 *
 * @example
 * # Generate docs from GitHub repository
 * npx doc-tools generate helm-spec \
 *   --chart-dir https://github.com/redpanda-data/helm-charts \
 *   --tag v5.9.0 \
 *   --output-dir modules/deploy/pages
 *
 * # Generate docs from local chart directory
 * npx doc-tools generate helm-spec \
 *   --chart-dir ./charts/redpanda \
 *   --output-dir docs/modules/deploy/pages
 *
 * # Use custom README and output suffix
 * npx doc-tools generate helm-spec \
 *   --chart-dir https://github.com/redpanda-data/helm-charts \
 *   --tag v5.9.0 \
 *   --readme docs/README.md \
 *   --output-suffix -values.adoc
 *
 * @requirements
 * - For GitHub URLs: Git and internet connection
 * - For local charts: Chart directory must contain Chart.yaml
 * - README.md file in chart directory (optional but recommended)
 * - helm-docs and pandoc must be installed
 * - To convert links: a docs checkout with Antora installed (npm install in redpanda-data/docs),
 *   plus a checkout of each --lender component. Running from a directory that holds antora.yml
 *   turns conversion on
 */
automation
  .command('helm-spec')
  .description('Generate AsciiDoc documentation for Helm charts. Requires either --tag or --branch for GitHub URLs.')
  .option('--chart-dir <dir|url>', 'Chart directory or GitHub URL', 'https://github.com/redpanda-data/operator-enterprise/charts')
  .option('-t, --tag <tag>', 'Git tag for released content')
  .option('-b, --branch <branch>', 'Branch name for in-progress content')
  .option('--readme <file>', 'Relative README.md path inside each chart dir', 'README.md')
  .option('--output-dir <dir>', 'Where to write generated AsciiDoc files', 'modules/reference/pages')
  .option('--output-suffix <suffix>', 'Suffix to append to each chart name', '-helm-spec.adoc')
  .option('--docs-root <dir>', 'Docs checkout whose pages docs.redpanda.com URLs are converted into xrefs against (default: the current directory when it holds antora.yml)')
  .option('--lender <path...>', 'Other component checkouts read into the same catalog, so URLs that point at their pages become component-qualified xrefs (for example ../rp-connect-docs)')
  .action(async (opts) => {
    verifyHelmDependencies()

    let root = opts.chartDir
    let tmpClone = null

    if (/^https?:\/\/github\.com\//.test(root)) {
      if (!opts.tag && !opts.branch) {
        console.error('Error: When using a GitHub URL you must pass either --tag or --branch')
        process.exit(1)
      }
      if (opts.tag && opts.branch) {
        console.error('Error: Cannot specify both --tag and --branch')
        process.exit(1)
      }

      let gitRef = opts.tag || opts.branch

      if (opts.tag && !gitRef.startsWith('v')) {
        gitRef = `v${gitRef}`
        console.log(`ℹ️  Auto-prepending "v" to tag: ${gitRef}`)
      }

      const u = new URL(root)
      const parts = u.pathname.replace(/\.git$/, '').split('/').filter(Boolean)
      if (parts.length < 2) {
        console.error(`Error: Invalid GitHub URL: ${root}`)
        process.exit(1)
      }
      const [owner, repo, ...sub] = parts
      const repoUrl = `https://${u.host}/${owner}/${repo}.git`

      // redpanda-operator is the name the repo had before it was renamed.
      if (opts.tag && owner === 'redpanda-data' && ['operator-enterprise', 'redpanda-operator'].includes(repo)) {
        if (!gitRef.startsWith('operator/')) {
          gitRef = `operator/${gitRef}`
          console.log(`ℹ️  Auto-prepending "operator/" to tag: ${gitRef}`)
        }
      }

      console.log(`Verifying ${repoUrl}@${gitRef}…`)
      const ok = spawnSync(
        'git',
        ['ls-remote', '--exit-code', repoUrl, `refs/heads/${gitRef}`, `refs/tags/${gitRef}`],
        { stdio: 'ignore' }
      ).status === 0
      if (!ok) {
        console.error(`Error: ${gitRef} not found on ${repoUrl}`)
        process.exit(1)
      }

      const { getAuthenticatedGitHubUrl, hasGitHubToken } = require('../cli-utils/github-token')

      tmpClone = fs.mkdtempSync(path.join(os.tmpdir(), 'helm-'))

      let cloneUrl = repoUrl
      if (hasGitHubToken() && repoUrl.includes('github.com')) {
        cloneUrl = getAuthenticatedGitHubUrl(repoUrl)
        console.log(`Cloning ${repoUrl}@${gitRef} → ${tmpClone} (authenticated)`)
      } else {
        console.log(`Cloning ${repoUrl}@${gitRef} → ${tmpClone}`)
      }

      if (spawnSync('git', ['clone', '--depth', '1', '--branch', gitRef, cloneUrl, tmpClone], { stdio: 'inherit' }).status !== 0) {
        console.error('Error: git clone failed')
        process.exit(1)
      }
      root = sub.length ? path.join(tmpClone, sub.join('/')) : tmpClone
    }

    if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) {
      console.error(`Error: Chart root not found: ${root}`)
      process.exit(1)
    }
    let charts = []
    if (fs.existsSync(path.join(root, 'Chart.yaml'))) {
      charts = [root]
    } else {
      charts = fs.readdirSync(root)
        .map((n) => path.join(root, n))
        .filter((p) => fs.existsSync(path.join(p, 'Chart.yaml')))
    }
    if (charts.length === 0) {
      console.error(`Error: No charts found under: ${root}`)
      process.exit(1)
    }

    const outDir = path.resolve(opts.outputDir)
    fs.mkdirSync(outDir, { recursive: true })

    // The charts' value comments carry absolute docs.redpanda.com URLs, most
    // of them to /current/. Convert them against the docs checkout, as
    // crd-spec does, so that a page on a version branch links to its own
    // version's pages. Left as URLs, the url-to-xref extension resolves them
    // at site build time to the latest version, whatever version the page is
    // in. A URL that matches no page in the checkout is left as written and
    // listed.
    const docsRoot = opts.docsRoot
      ? path.resolve(opts.docsRoot)
      : (fs.existsSync(path.join(process.cwd(), 'antora.yml')) ? process.cwd() : null)
    const lenders = (opts.lender || []).map((dir) => path.resolve(dir))
    if (!docsRoot && lenders.length) {
      console.error('Error: --lender needs a docs checkout to convert against: run inside a docs checkout or pass --docs-root')
      process.exit(1)
    }
    if (!docsRoot) {
      console.warn('⚠️ No docs checkout to map against (pass --docs-root); docs.redpanda.com URLs are left as written.')
    }

    const written = []
    for (const chartPath of charts) {
      const name = path.basename(chartPath)
      console.log(`Processing chart "${name}"…`)

      console.log(`helm-docs in ${chartPath}`)
      let r = spawnSync('helm-docs', { cwd: chartPath, stdio: 'inherit' })
      if (r.status !== 0) process.exit(r.status)

      const md = path.join(chartPath, opts.readme)
      if (!fs.existsSync(md)) {
        console.error(`Error: README not found: ${md}`)
        process.exit(1)
      }
      const outFile = path.join(outDir, `k-${name}${opts.outputSuffix}`)
      console.log(`pandoc ${md} → ${outFile}`)
      fs.mkdirSync(path.dirname(outFile), { recursive: true })
      const { markdownToAsciiDoc } = require('../cli-utils/helm-commented-values')
      let converted
      try {
        converted = markdownToAsciiDoc(fs.readFileSync(md, 'utf8')) + '\n'
      } catch (err) {
        console.error(`Error: ${err.message}`)
        process.exit(1)
      }

      const { formatHelmSpec } = require('../cli-utils/format-helm-spec')
      let doc = formatHelmSpec(converted)

      // helm-docs only renders keys that exist in the YAML tree, so optional
      // values that ship commented out never appear in the reference. Pull
      // documented commented-out keys from values.yaml and inject them. This
      // runs after formatHelmSpec so the injected body sections are not affected
      // by the blank-line normalization that its header fix performs. The
      // comments are Markdown, so each one goes through markdownToAsciiDoc on
      // the way in, like the README did.
      const valuesFile = path.join(chartPath, 'values.yaml')
      if (fs.existsSync(valuesFile)) {
        const { extractCommentedValueDocs, injectIntoAsciiDoc, filterEntriesBySchema } = require('../cli-utils/helm-commented-values')
        try {
          let entries = extractCommentedValueDocs(fs.readFileSync(valuesFile, 'utf8'))

          // Deprecation notices and other prose can produce paths the chart
          // no longer accepts (for example the removed
          // storage.tiered.credentialsSecretRef.configurationKey). When the
          // chart ships a values schema, drop any path it provably rejects.
          const schemaFile = path.join(chartPath, 'values.schema.json')
          if (entries.length > 0 && fs.existsSync(schemaFile)) {
            const schema = JSON.parse(fs.readFileSync(schemaFile, 'utf8'))
            const { accepted, rejected } = filterEntriesBySchema(entries, schema)
            if (rejected.length > 0) {
              console.warn(`Warning: Skipping ${rejected.length} commented-out value(s) rejected by values.schema.json: ${rejected.map((e) => e.path).join(', ')}`)
            }
            entries = accepted
          }

          if (entries.length > 0) {
            const { doc: withInjected, injected, sectionsFound } = injectIntoAsciiDoc(doc, entries, { toAsciiDoc: markdownToAsciiDoc })
            doc = withInjected
            if (injected.length > 0) {
              console.log(`Documented ${injected.length} commented-out value(s): ${injected.join(', ')}`)
            } else if (sectionsFound === 0) {
              // Without this, a heading-level change upstream would silently
              // drop every documented commented-out value from the reference.
              console.warn(`Warning: No value section headings found in ${name} to anchor commented-out value docs; dropped: ${entries.map((e) => e.path).join(', ')}`)
            }
          }
        } catch (err) {
          console.warn(`Warning: Skipping commented-out value docs for ${name}: ${err.message}`)
        }
      }

      // Same marker shape as every doc-tools generator; convert-to-markdown
      // reads it and reports the provenance in the Markdown twins.
      const helmMarker = generatedMarker('helm-docs', `the ${name} chart's values.yaml and README in redpanda-data/operator-enterprise`) + '\n\n'
      doc = helmMarker + doc
      fs.writeFileSync(outFile, doc, 'utf8')
      written.push(outFile)

      console.log(`Done: Wrote ${outFile}`)
    }

    if (tmpClone) fs.rmSync(tmpClone, { recursive: true, force: true })

    // The catalog is built after every chart page is written, so a URL to a
    // section this run added, or to a chart page written later in the loop,
    // resolves on the first run.
    if (docsRoot) {
      const { buildDocsResolverContext, describeResolverContext, convertDocsLinksInFile, formatDocsLinkReport } =
        require('../cli-utils/docs-links-to-xrefs.js')
      let linkContext
      try {
        linkContext = await buildDocsResolverContext(docsRoot, { lenders })
      } catch (err) {
        console.error(`Error: Cannot map docs URLs to xrefs: ${err.message}. The chart pages were written with their docs URLs left as written.`)
        process.exit(1)
      }
      console.log(describeResolverContext(linkContext, docsRoot))
      for (const outFile of written) {
        console.log(formatDocsLinkReport(convertDocsLinksInFile(outFile, linkContext), outFile, linkContext))
      }
    }
  })

/**
 * generate cloud-regions
 *
 * @description
 * Generates a formatted table of Redpanda Cloud regions, tiers, and availability information
 * by fetching data from the private cloudv2-infra repository. Reads a YAML configuration file
 * that contains master data for cloud infrastructure, parses region and tier information, and
 * generates either Markdown or AsciiDoc tables for documentation. Supports custom templates
 * and dry-run mode for previewing output.
 *
 * A custom template is a Handlebars file inside this repository and receives this context:
 * `providers`, each with `name` ("GCP"), `displayName` ("Google Cloud Platform (GCP)") and
 * `regions`, each region with `name`, `zones` (comma separated) and `tiers`; `clusterType`,
 * the cluster type the data was filtered to, set only with --cluster-type, in which case the
 * tier entries carry no per-tier cluster type; and `lastUpdated`, an ISO timestamp. The
 * bundled templates in tools/cloud-regions show all of it in use. The template decides the
 * markup, so with --template the --format value is only checked for validity.
 *
 * @why
 * Cloud region data changes frequently as new regions are added and tier availability evolves.
 * The cloudv2-infra repository contains the source of truth for cloud infrastructure. Manual
 * documentation becomes outdated quickly. This automation fetches the latest data directly from
 * the infrastructure repository, ensuring documentation always reflects current cloud offerings.
 * Weekly or triggered updates keep docs in sync with cloud expansion.
 *
 * @example
 * # Basic: Generate Markdown table
 * export GITHUB_TOKEN=ghp_xxx
 * npx doc-tools generate cloud-regions
 *
 * # Generate AsciiDoc format
 * export GITHUB_TOKEN=ghp_xxx
 * npx doc-tools generate cloud-regions --format adoc
 *
 * # Preview without writing file
 * export GITHUB_TOKEN=ghp_xxx
 * npx doc-tools generate cloud-regions --dry-run
 *
 * # Use custom output file
 * export GITHUB_TOKEN=ghp_xxx
 * npx doc-tools generate cloud-regions \
 *   --output custom/path/regions.md
 *
 * # Generate an AsciiDoc partial for one cluster type with a custom template
 * export GITHUB_TOKEN=ghp_xxx
 * npx doc-tools generate cloud-regions --format adoc --cluster-type BYOC \
 *   --template docs-data/templates/cloud-regions.hbs \
 *   --output modules/reference/partials/generated/regions-byoc.adoc
 *
 * # Use different branch for testing
 * export GITHUB_TOKEN=ghp_xxx
 * npx doc-tools generate cloud-regions --ref staging
 *
 * @requirements
 * - GitHub token with access to redpanda-data/cloudv2-infra repository
 * - Token is resolved from REDPANDA_GITHUB_TOKEN, ACTIONS_BOT_TOKEN, GITHUB_TOKEN, VBOT_GITHUB_API_TOKEN, GH_TOKEN, or GIT_CREDENTIALS, in that priority order (an API call, so the git credential is the last resort)
 * - Internet connection to access GitHub API
 */
automation
  .command('cloud-regions')
  .description('Generate Markdown table of cloud regions and tiers from GitHub YAML file')
  .option('--output <file>', 'Output file (relative to repo root, must stay inside the repository)', 'cloud-controlplane/x-topics/cloud-regions.md')
  .option('--format <fmt>', 'Output format: md (Markdown) or adoc (AsciiDoc)', 'md')
  .option('--owner <owner>', 'GitHub repository owner', 'redpanda-data')
  .option('--repo <repo>', 'GitHub repository name', 'cloudv2-infra')
  .option('--path <path>', 'Path to YAML file in repository', 'apps/master-data-reconciler/manifests/overlays/production/master-data.yaml')
  .option('--ref <ref>', 'Git reference (branch, tag, or commit SHA)', 'integration')
  .option('--template <path>', 'Path to custom Handlebars template (relative to repo root, must stay inside the repository)')
  .option('--cluster-type <type>', 'Only include regions/tiers available for this cluster type, such as BYOC or Dedicated (requires --output or --dry-run)')
  .option('--dry-run', 'Print output to stdout instead of writing file')
  .action(async (options, command) => {
    const { generateCloudRegions } = require('../tools/cloud-regions/generate-cloud-regions.js')
    const { getGitHubApiToken } = require('../cli-utils/github-token')

    try {
      // The default output path holds the unfiltered table, so a filtered run
      // that forgets --output silently replaces it, and the documented
      // BYOC-then-Dedicated pair would leave only whichever ran last.
      if (options.clusterType && !options.dryRun && command.getOptionValueSource('output') === 'default') {
        throw new Error('--cluster-type needs its own destination: pass --output <file> for the filtered table, or --dry-run to preview it.')
      }
      // Contain every caller-supplied path before doing any work: both options
      // are also reachable through the MCP server, so --template must not read
      // and --output must not write outside the repository.
      const repoRoot = findRepoRoot()
      const templatePath = options.template
        ? resolveInsideRepo(repoRoot, options.template, '--template')
        : undefined
      if (templatePath && !fs.existsSync(templatePath)) {
        throw new Error(`Custom template not found: ${templatePath}`)
      }
      const absOutput = options.dryRun
        ? undefined
        : resolveInsideRepo(repoRoot, options.output, '--output')
      const token = getGitHubApiToken()
      if (!token) {
        throw new Error('GitHub token is required to fetch from private cloudv2-infra repo.')
      }
      const fmt = (options.format || 'md').toLowerCase()
      const out = await generateCloudRegions({
        owner: options.owner,
        repo: options.repo,
        path: options.path,
        ref: options.ref,
        format: fmt,
        token,
        template: templatePath,
        clusterType: options.clusterType
      })
      if (options.dryRun) {
        process.stdout.write(out)
        console.log(`\nDone: (dry-run) ${fmt === 'adoc' ? 'AsciiDoc' : 'Markdown'} output printed to stdout.`)
      } else {
        fs.mkdirSync(path.dirname(absOutput), { recursive: true })
        fs.writeFileSync(absOutput, out, 'utf8')
        console.log(`Done: Wrote ${absOutput}`)
      }
    } catch (err) {
      console.error(`Error: Failed to generate cloud regions: ${err.message}`)
      process.exit(1)
    }
  })

/**
 * generate redpanda-release-notes
 *
 * @description
 * Converts a Self-Managed rpchangelog release body into a candidate AsciiDoc
 * section and inserts it into the Redpanda Release Notes page, newest-first.
 * Applies the mechanical guards: GA tags only (a prerelease is a no-op), the
 * `:earliest-tracked-version:` floor, and idempotency (an already-present
 * version is a no-op). The section carries de-noised source prose as plain
 * bullets — it is a CANDIDATE for the curation step that rewrites voice, adds
 * `Area::` labels, normalizes units, and phrases CVEs.
 *
 * In phase 1, a backticked name that matches a property in the release
 * series' redpanda-properties-<tag>.json becomes a `prop:<name>[link=true]` link. The
 * file is found in modules/reference/attachments/ unless --properties-file
 * names one. With no file, names stay monospace and a warning is logged.
 *
 * @why
 * Release notes are the one reference surface whose source of truth is
 * engineer-authored prose rather than code, so the deterministic part
 * (parsing, de-noising, de-duplicating backports, ordering, insertion) is
 * split from the editorial part. This command is the deterministic half; it is
 * unit-tested and makes no editorial change.
 *
 * @example
 * # Phase 1: build the candidate the curation skill will edit (no page touched).
 * # Paths must stay inside the repository; write the fetched body somewhere local.
 * npx doc-tools generate redpanda-release-notes \
 *   --tag v26.2.3 --date 2026-09-15 --body docs-data/v26.2.3-body.md --section-only > candidate.adoc
 *
 * # (the sm-release-notes skill curates candidate.adoc into curated.adoc)
 *
 * # Phase 2: insert the curated section into the page under the guards
 * npx doc-tools generate redpanda-release-notes \
 *   --tag v26.2.3 --section-file curated.adoc
 *
 * @requirements
 * - Phase 1 needs --body (+ --date); phase 2 needs --section-file. Fetching the
 *   body from the private streaming-enterprise release, and running the curation
 *   skill between the two phases, are wired by the docs-repo workflow, not here.
 */
automation
  .command('redpanda-release-notes')
  .description('Generate a Self-Managed release-notes section from an rpchangelog release body')
  .requiredOption('--tag <tag>', 'GA release tag, such as v26.2.3')
  .option('--body <file>', 'Phase 1: rpchangelog release body markdown to build a candidate from (relative to repo root, must stay inside the repository)')
  .option('--section-file <file>', 'Phase 2: a curated section (from the sm-release-notes skill) to insert (relative to repo root, must stay inside the repository)')
  .option('--date <date>', 'Authored release date as YYYY-MM-DD (required with --body; confirmed on the PR)')
  .option('--page <file>', 'Target release-notes page (relative to repo root, must stay inside the repository)', 'modules/reference/pages/releases/redpanda.adoc')
  .option('--properties-file <file>', 'Phase 1: property JSON whose names become prop: links (relative to repo root, must stay inside the repository). Default: the newest redpanda-properties-<tag>.json in modules/reference/attachments/ for the tag\'s release series')
  .option('--section-only', 'Phase 1 only: print the candidate section and do not read or modify the page')
  .option('--dry-run', 'Print output to stdout instead of writing the page')
  .action(async (options) => {
    const {
      generateReleaseNotes,
      buildReleaseSection,
      isGaTag,
    } = require('../tools/redpanda-release-notes/generate-release-notes.js')
    const {
      ATTACHMENTS_DIR,
      findPropertiesFile,
      loadPropertyNames,
    } = require('../tools/redpanda-release-notes/property-names.js')
    try {
      const repoRoot = findRepoRoot()

      // Exactly one input: --body (phase 1, build a candidate) XOR --section-file
      // (phase 2, insert the curated section). Curation sits between them.
      const hasBody = Boolean(options.body)
      const hasSection = Boolean(options.sectionFile)
      if (hasBody === hasSection) {
        throw new Error('Provide exactly one of --body (phase 1) or --section-file (phase 2).')
      }
      if (hasBody && !options.date) {
        throw new Error('--date is required with --body.')
      }

      const readInside = (rel, label) => {
        const abs = resolveInsideRepo(repoRoot, rel, label)
        if (!fs.existsSync(abs)) throw new Error(`File not found for ${label}: ${abs}`)
        return abs
      }

      // Phase 1 links known property names. An explicit --properties-file must
      // exist; a missing default only means names stay monospace.
      const readPropertyNames = () => {
        const file = options.propertiesFile
          ? readInside(options.propertiesFile, '--properties-file')
          : findPropertiesFile(path.join(repoRoot, ATTACHMENTS_DIR), options.tag)
        if (!file) {
          console.warn(`[release-notes] WARN: no property file for ${options.tag} in ${ATTACHMENTS_DIR}; property names stay monospace.`)
          return undefined
        }
        return loadPropertyNames(file)
      }

      // Phase-1 candidate preview: emit the candidate for the curation step. No
      // page is read or written — this is the LLM step's input, nothing else.
      if (options.sectionOnly) {
        if (!hasBody) throw new Error('--section-only applies to --body (candidate generation).')
        // Same GA-only contract as the insert path: a non-GA tag is a clean
        // no-op, not an "invalid version" throw from buildReleaseSection.
        if (!isGaTag(options.tag)) {
          console.log(`[release-notes] Skipped: not a GA tag: ${options.tag}`)
          return
        }
        const body = fs.readFileSync(readInside(options.body, '--body'), 'utf8')
        const section = buildReleaseSection({
          body, version: options.tag, date: options.date, propertyNames: readPropertyNames(),
        })
        process.stdout.write(section)
        return
      }

      const pagePath = readInside(options.page, '--page')
      const pageContent = fs.readFileSync(pagePath, 'utf8')
      const genArgs = { tag: options.tag, date: options.date, pageContent }
      if (hasBody) {
        genArgs.body = fs.readFileSync(readInside(options.body, '--body'), 'utf8')
        genArgs.propertyNames = readPropertyNames()
      } else {
        genArgs.section = fs.readFileSync(readInside(options.sectionFile, '--section-file'), 'utf8')
      }
      const result = generateReleaseNotes(genArgs)

      if (result.status === 'skipped') {
        // A guard miss is a clean no-op, not an error: the workflow runs this on
        // every release and most runs have nothing to add.
        console.log(`[release-notes] Skipped: ${result.reason}`)
        return
      }

      if (options.dryRun) {
        process.stdout.write(result.content)
        console.log(`\nDone: (dry-run) updated page for ${options.tag} printed to stdout.`)
      } else {
        fs.writeFileSync(pagePath, result.content, 'utf8')
        console.log(`Done: Inserted the ${options.tag} section into ${pagePath}`)
      }
    } catch (err) {
      console.error(`Error: Failed to generate release notes: ${err.message}`)
      process.exit(1)
    }
  })

/**
 * generate k8s-release-notes
 *
 * @description
 * Builds release notes for the Redpanda Operator and the Helm charts from the
 * operator repository's changelog (the body of each GitHub Release there).
 * The tag picks the project and the target page: `operator/vX.Y.Z`,
 * `charts/redpanda/vX.Y.Z`, or `charts/console/vX.Y.Z`. Any other tag,
 * including a prerelease, is a no-op.
 *
 * Phase 1 (--body --section-only) prints a candidate section: Markdown
 * converted to AsciiDoc, hard-wrapped paragraphs joined, and issue numbers,
 * ticket keys, and links into the redpanda-data GitHub organization removed.
 *
 * Phase 2 (--section-file --source-body) takes the curated section and checks
 * it: its headings, that nothing in it points into private systems, and that
 * every code span and version number in it also appears in the release body.
 * It then adds the anchor, the source hash line, the "Before you upgrade"
 * callout, and a pinned upgrade command, puts the section into the page in
 * version order, and rebuilds the summary table at the top of the page. The
 * chart version must be listed in the public Helm index, so the command works.
 * A page that already holds the version from the same body is left alone; a
 * changed body replaces the section.
 *
 * --changes gives both phases the release's changes.json: its changelog
 * entries as data, with the audience and upgrade effects the engineers
 * declared on each one. Entries declared internal are left out. The upgrade
 * notes the entries declare become "Before you upgrade" exactly as written.
 * When every entry declares its upgrade effects, nothing else is added to
 * that list. The curated section is then checked against the published
 * entries only, and may not have fewer entries of a kind than are declared
 * public. If every entry is internal, phase 1 prints nothing and exits 0. A
 * release without changes.json works as before.
 *
 * Phase 2 also rejects markup that release notes do not need (includes,
 * macros, passthroughs, attribute entries), links and listing lines that the
 * source does not have, and a block that is never closed.
 *
 * --lint checks a whole page for text that points into private systems and
 * exits 1 if it finds any.
 *
 * @why
 * The operator repository is private, so its changelogs and releases are not
 * readable by customers. The changelog is engineer-authored prose, so the
 * deterministic part (parsing, removing private references, the checks, the
 * command, insertion) is split from the editorial part, which a curation step
 * does between the two phases.
 *
 * @example
 * # Phase 1: build the candidate
 * npx doc-tools generate k8s-release-notes \
 *   --tag operator/v26.2.6 --date 2026-11-11 --body docs-data/body.md --section-only > candidate.adoc
 *
 * # Phase 2: check and insert the curated section
 * npx doc-tools generate k8s-release-notes \
 *   --tag operator/v26.2.6 --section-file curated.adoc --source-body docs-data/body.md --wait 900
 *
 * # Check a page
 * npx doc-tools generate k8s-release-notes --lint --page modules/reference/pages/releases/operator.adoc
 *
 * @requirements
 * - Fetching the release body from the private operator repository and running
 *   the curation step are wired by the docs-repo workflow, not here.
 * - Phase 2 reads https://charts.redpanda.com/index.yaml.
 */
automation
  .command('k8s-release-notes')
  .description('Generate release notes for the Redpanda Operator and Helm charts from a changelog release body')
  .option('--tag <tag>', 'GA release tag, such as operator/v26.2.6 or charts/redpanda/v26.2.6')
  .option('--body <file>', 'Phase 1: release body markdown to build a candidate from (relative to repo root, must stay inside the repository)')
  .option('--date <date>', 'Release date as YYYY-MM-DD. Required in phase 1. In phase 2, the curated section must carry it')
  .option('--public-body <file>', 'Phase 1 with --changes: also write the published entries as Markdown to this file (relative to repo root, must stay inside the repository). Give the curation step this file in place of the release body, which still has the entries declared internal')
  .option('--section-only', 'Phase 1: print the candidate section')
  .option('--section-file <file>', 'Phase 2: the curated section to check and insert (relative to repo root, must stay inside the repository)')
  .option('--source-body <file>', 'Phase 2: the release body the curated section came from (relative to repo root, must stay inside the repository)')
  .option('--changes <file>', 'Both phases: the release\'s changes.json, its changelog entries as data (relative to repo root, must stay inside the repository). Entries declared internal are left out, and the upgrade notes the entries declare are used as written')
  .option('--page <file>', 'Target page (relative to repo root, must stay inside the repository). Default: the page for the tag\'s project')
  .option('--index-url <url>', 'Helm repository index to check the chart version against', 'https://charts.redpanda.com/index.yaml')
  .option('--wait <seconds>', 'Phase 2: keep retrying this long for the chart version to appear in the Helm index', '0')
  .option('--lint', 'Check --page for text that points into private systems')
  .option('--dry-run', 'Print the updated page to stdout instead of writing it')
  .action(async (options) => {
    const {
      buildCandidate,
      waitForChart,
      publishSection,
      lintPage,
      LOG_TAG,
    } = require('../tools/k8s-release-notes/generate-k8s-release-notes.js')
    const { parseTag } = require('../tools/k8s-release-notes/projects.js')
    const { fetchChartEntries } = require('../extensions/version-fetcher/fetch-helm-chart-index.js')
    try {
      const repoRoot = findRepoRoot()
      const readInside = (rel, label) => {
        const abs = resolveInsideRepo(repoRoot, rel, label)
        if (!fs.existsSync(abs)) throw new Error(`File not found for ${label}: ${abs}`)
        return abs
      }

      if (options.lint) {
        if (!options.page) throw new Error('--lint needs --page.')
        const findings = lintPage(fs.readFileSync(readInside(options.page, '--page'), 'utf8'))
        if (!findings.length) {
          console.log(`Done: ${options.page} has no private references.`)
          return
        }
        for (const f of findings) console.error(`${options.page}:${f.line}: ${f.kind}: ${f.match}`)
        process.exit(1)
      }

      if (!options.tag) throw new Error('--tag is required.')
      const hasBody = Boolean(options.body)
      const hasSection = Boolean(options.sectionFile)
      if (hasBody === hasSection) {
        throw new Error('Provide exactly one of --body (phase 1) or --section-file (phase 2).')
      }
      // Status lines go to stderr: phase 1 prints the candidate on stdout.
      const parsedTag = parseTag(options.tag)
      if (!parsedTag) {
        console.error(`${LOG_TAG} Skipped: not a GA tag of a published project: ${options.tag}`)
        return
      }

      if (hasBody) {
        if (!options.sectionOnly) throw new Error('--body builds a candidate; pass --section-only.')
        if (!options.date) throw new Error('--date is required with --body.')
        const result = buildCandidate({
          tag: options.tag,
          date: options.date,
          body: fs.readFileSync(readInside(options.body, '--body'), 'utf8'),
          changes: options.changes ? fs.readFileSync(readInside(options.changes, '--changes'), 'utf8') : undefined,
        })
        if (result.status === 'empty') {
          // Nothing to publish. The candidate is empty and the exit code is 0,
          // so the caller can tell this from a failure.
          console.error(`${LOG_TAG} Nothing to publish: ${result.reason}.`)
          return
        }
        for (const kind of result.unknownKinds) {
          console.warn(`${LOG_TAG} WARN: skipped unknown changelog kind "${kind}".`)
        }
        if (options.publicBody) {
          if (!result.publicBody) throw new Error('--public-body needs --changes.')
          fs.writeFileSync(resolveInsideRepo(repoRoot, options.publicBody, '--public-body'), result.publicBody, 'utf8')
        }
        process.stdout.write(result.section)
        return
      }

      if (!options.sourceBody) throw new Error('--source-body is required with --section-file.')
      const waitSeconds = Number(options.wait)
      if (!Number.isFinite(waitSeconds) || waitSeconds < 0) throw new Error('--wait takes a number of seconds.')
      const chartEntry = await waitForChart({
        chart: parsedTag.project.chart,
        version: parsedTag.version,
        waitSeconds,
        fetchEntries: ({ chart }) => fetchChartEntries({ url: options.indexUrl, chart }),
      })
      const pagePath = readInside(options.page || parsedTag.project.page, '--page')
      const result = publishSection({
        tag: options.tag,
        curated: fs.readFileSync(readInside(options.sectionFile, '--section-file'), 'utf8'),
        sourceBody: fs.readFileSync(readInside(options.sourceBody, '--source-body'), 'utf8'),
        changes: options.changes ? fs.readFileSync(readInside(options.changes, '--changes'), 'utf8') : undefined,
        date: options.date,
        pageContent: fs.readFileSync(pagePath, 'utf8'),
        chartEntry,
      })
      if (result.status === 'skipped') {
        console.log(`${LOG_TAG} Skipped: ${result.reason}`)
        return
      }
      if (options.dryRun) {
        process.stdout.write(result.content)
        console.error(`\nDone: (dry-run) ${result.action} the ${options.tag} section; page printed to stdout.`)
      } else {
        fs.writeFileSync(pagePath, result.content, 'utf8')
        console.log(`Done: ${result.action} the ${options.tag} section in ${pagePath}`)
      }
    } catch (err) {
      console.error(`Error: Failed to generate release notes: ${err.message}`)
      process.exit(1)
    }
  })

/**
 * generate operator-flags
 *
 * @description
 * Generates the Redpanda Operator flag reference (reference:k-operator-flags.adoc) and the
 * operator-flags-<version>.json attachment that the opflag: and opflagval: macros read. Builds
 * the operator's own `run` command at the given release with Go and walks every flag it
 * registers, deprecated and hidden ones included, so types and defaults match the release.
 *
 * @example
 * npx doc-tools generate operator-flags --tag operator/v26.2.5
 * npx doc-tools generate operator-flags --tag operator/v26.3.1 --source-dir ../redpanda-operator
 * npx doc-tools generate operator-flags --source-dir ../redpanda-operator --operator-version v26.3.1
 *
 * @requirements
 * - Go toolchain
 * - A GitHub token (REDPANDA_GITHUB_TOKEN, GITHUB_TOKEN or GH_TOKEN) to clone the private operator repository, unless --source-dir is given
 */
automation
  .command('operator-flags')
  .description('Generate the Redpanda Operator flag reference and its data from an operator release. Requires --tag, --branch or --source-dir.')
  .option('-t, --tag <operatorTag>', 'Operator release tag, such as operator/v26.2.5')
  .option('-b, --branch <branch>', 'Operator branch for in-progress content (requires --operator-version)')
  .option('--operator-version <version>', 'The operator version the output is for, such as v26.3.1 (defaults to the tag)')
  .option('--source-dir <dir>', 'An existing redpanda-operator checkout to read instead of cloning. With --tag, the tag is recorded as the source ref')
  .option('--docs-dir <dir>', 'The docs checkout to write into', '.')
  .option('--data-only', 'Write the JSON attachment only, not the reference page')
  .action((opts) => {
    try {
      const { generateOperatorFlags } = require('../tools/operator-flags')
      const result = generateOperatorFlags({
        tag: opts.tag,
        branch: opts.branch,
        version: opts.operatorVersion,
        sourceDir: opts.sourceDir,
        docsDir: opts.docsDir,
        dataOnly: Boolean(opts.dataOnly),
      })
      console.log(`Done: ${result.flags} flags (${result.deprecated} deprecated) for Redpanda Operator ${result.version}.`)
      process.exit(0)
    } catch (err) {
      console.error(`Error: ${err.message}`)
      process.exit(1)
    }
  })

/**
 * generate crd-spec
 *
 * @description
 * Generates Kubernetes Custom Resource Definition (CRD) reference documentation by parsing
 * Go type definitions from the Redpanda Operator repository. Uses the crd-ref-docs tool to
 * extract API field definitions, types, descriptions, and validation rules from Go struct tags
 * and comments, then generates comprehensive AsciiDoc documentation. Supports both local Go
 * source directories and GitHub URLs for operator versions.
 *
 * When to use --tag vs --branch:
 * - Use --tag for released content (GA or beta releases). Tags reference specific release points.
 * - Use --branch for in-progress content (unreleased features). Branches track ongoing development.
 *
 * Links: the Go doc comments link to docs.redpanda.com with absolute URLs. When the command
 * runs inside a docs checkout (or is given --docs-root), every URL that matches a page of that
 * checkout, directly or through a page alias, is rewritten as an xref so the committed page
 * keeps one link form across regenerations. URLs that match no page are left as written and
 * listed in the output. URLs that point at another component (Redpanda Connect, Cloud) are
 * converted only when that component's checkout is passed with --lender; they then become
 * component-qualified xrefs (connect:module:page, version-pinned when the URL names a version
 * that is not the component's latest).
 *
 * @why
 * Kubernetes CRDs define complex APIs for deploying and managing Redpanda. The API schema
 * is defined in Go code with hundreds of fields across nested structures. Manual documentation
 * is error-prone and becomes outdated as the API evolves. This automation uses specialized
 * tooling (crd-ref-docs) to extract API documentation directly from Go source code, ensuring
 * accuracy and completeness. It captures field types, validation rules, and descriptions that
 * are essential for users configuring Redpanda in Kubernetes.
 *
 * @example
 * # Generate CRD docs for specific operator tag
 * npx doc-tools generate crd-spec --tag operator/v2.2.6-25.3.1
 *
 * # Version without prefix (auto-prepends operator/)
 * npx doc-tools generate crd-spec --tag v25.1.2
 *
 * # Generate from release branch
 * npx doc-tools generate crd-spec --branch release/v2.2.x
 *
 * # Generate from main branch
 * npx doc-tools generate crd-spec --branch main
 *
 * # Generate from any custom branch
 * npx doc-tools generate crd-spec --branch dev
 *
 * # Also convert links to Redpanda Connect pages
 * npx doc-tools generate crd-spec --tag operator/v2.2.6-25.3.1 --lender ../rp-connect-docs
 *
 * # Use custom templates and output location
 * npx doc-tools generate crd-spec \
 *   --tag operator/v2.2.6-25.3.1 \
 *   --templates-dir custom/templates \
 *   --output modules/reference/pages/operator-crd.adoc
 *
 * @requirements
 * - For GitHub URLs: Git and internet connection
 * - crd-ref-docs tool (automatically installed if missing)
 * - Go toolchain for running crd-ref-docs
 * - To convert links: a docs checkout with Antora installed (npm install in redpanda-data/docs),
 *   plus a checkout of each --lender component
 */
automation
  .command('crd-spec')
  .description('Generate Asciidoc documentation for Kubernetes CRD references. Requires either --tag or --branch.')
  .option('-t, --tag <operatorTag>', 'Operator release tag for GA/beta content')
  .option('-b, --branch <branch>', 'Branch name for in-progress content')
  .option('-s, --source-path <src>', 'CRD Go types dir or GitHub URL', 'https://github.com/redpanda-data/operator-enterprise/operator/api/redpanda/v1alpha2')
  .option('-d, --depth <n>', 'How many levels deep', '10')
  .option('--templates-dir <dir>', 'Asciidoctor templates dir', '.github/crd-config/templates/asciidoctor/operator')
  .option('--output <file>', 'Where to write the generated AsciiDoc file', 'modules/reference/pages/k-crd.adoc')
  .option('--docs-root <dir>', 'Docs checkout whose pages docs.redpanda.com URLs are converted into xrefs against (default: the current repo when run inside redpanda-data/docs)')
  .option('--lender <path...>', 'Other component checkouts read into the same catalog, so URLs that point at their pages become component-qualified xrefs (for example ../rp-connect-docs)')
  .action(async (opts) => {
    verifyCrdDependencies()

    if (!opts.tag && !opts.branch) {
      console.error('Error: Either --tag or --branch must be specified')
      process.exit(1)
    }
    if (opts.tag && opts.branch) {
      console.error('Error: Cannot specify both --tag and --branch')
      process.exit(1)
    }

    let configRef = opts.branch || (opts.tag.startsWith('operator/') ? opts.tag : `operator/${opts.tag}`)

    const configTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'crd-config-'))
    console.log(`Fetching crd-ref-docs-config.yaml from operator-enterprise@${configRef}…`)
    await fetchFromGithub(
      'redpanda-data',
      'operator-enterprise',
      'operator/crd-ref-docs-config.yaml',
      configTmp,
      'crd-ref-docs-config.yaml',
      configRef
    )
    const configPath = path.join(configTmp, 'crd-ref-docs-config.yaml')

    const repoRoot = findRepoRoot()
    const pkgJson = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'))
    const inDocs = pkgJson.name === 'redpanda-docs-playbook' || (pkgJson.repository && pkgJson.repository.url.includes('redpanda-data/docs'))
    let docsBranch = null

    if (!inDocs) {
      console.warn('⚠️ Not inside redpanda-data/docs; skipping branch suggestion.')
    } else {
      try {
        docsBranch = await determineDocsBranch(configRef)
        console.log(`Done: Detected docs repo; you should commit to branch '${docsBranch}'.`)
      } catch (err) {
        console.error(`Error: Unable to determine docs branch: ${err.message}`)
        process.exit(1)
      }
    }

    if (!fs.existsSync(opts.templatesDir)) {
      console.error(`Error: Templates directory not found: ${opts.templatesDir}`)
      process.exit(1)
    }

    let localSrc = opts.sourcePath
    let tmpSrc
    if (/^https?:\/\/github\.com\//.test(opts.sourcePath)) {
      const u = new URL(opts.sourcePath)
      const parts = u.pathname.split('/').filter(Boolean)
      if (parts.length < 2) {
        console.error(`Error: Invalid GitHub URL: ${opts.sourcePath}`)
        process.exit(1)
      }
      const [owner, repo, ...subpathParts] = parts
      const repoUrl = `https://${u.host}/${owner}/${repo}`
      const subpath = subpathParts.join('/')
      console.log(`Verifying "${configRef}" in ${repoUrl}…`)
      const ok = spawnSync('git', ['ls-remote', '--exit-code', repoUrl, `refs/tags/${configRef}`, `refs/heads/${configRef}`], { stdio: 'ignore' }).status === 0
      if (!ok) {
        console.error(`Error: Tag or branch "${configRef}" not found on ${repoUrl}`)
        process.exit(1)
      }
      const { getAuthenticatedGitHubUrl, hasGitHubToken } = require('../cli-utils/github-token')

      tmpSrc = fs.mkdtempSync(path.join(os.tmpdir(), 'crd-src-'))

      let cloneUrl = repoUrl
      if (hasGitHubToken() && repoUrl.includes('github.com')) {
        cloneUrl = getAuthenticatedGitHubUrl(repoUrl)
        console.log(`Cloning ${repoUrl}@${configRef} → ${tmpSrc} (authenticated)`)
      } else {
        console.log(`Cloning ${repoUrl}@${configRef} → ${tmpSrc}`)
      }

      if (spawnSync('git', ['clone', '--depth', '1', '--branch', configRef, cloneUrl, tmpSrc], { stdio: 'inherit' }).status !== 0) {
        console.error('Error: git clone failed')
        process.exit(1)
      }
      localSrc = subpath ? path.join(tmpSrc, subpath) : tmpSrc
      if (!fs.existsSync(localSrc)) {
        console.error(`Error: Subdirectory not found in repo: ${subpath}`)
        process.exit(1)
      }
    }

    const outputDir = path.dirname(opts.output)
    if (!fs.existsSync(outputDir)) {
      fs.mkdirSync(outputDir, { recursive: true })
    }

    const args = [
      '--source-path', localSrc,
      '--max-depth', opts.depth,
      '--templates-dir', opts.templatesDir,
      '--config', configPath,
      '--renderer', 'asciidoctor',
      '--output-path', opts.output
    ]
    console.log(`Running crd-ref-docs ${args.join(' ')}`)
    if (spawnSync('crd-ref-docs', args, { stdio: 'inherit' }).status !== 0) {
      console.error('Error: crd-ref-docs failed')
      process.exit(1)
    }

    // Go doc comments carry absolute docs.redpanda.com URLs (a Go comment
    // cannot hold an xref). Convert them against the docs checkout so the
    // committed page keeps one link form across regenerations, instead of
    // flipping between xrefs and URLs and burying the real changes in the
    // review diff (docs 2256). A URL that matches no page in the checkout is
    // left as written and listed; the url-to-xref extension still converts
    // cross-component URLs at site build time and warns about broken ones.
    const docsRoot = opts.docsRoot || (inDocs ? repoRoot : null)
    const lenders = (opts.lender || []).map((dir) => path.resolve(dir))
    if (!docsRoot && lenders.length) {
      console.error('Error: --lender needs a docs checkout to convert against: run inside redpanda-data/docs or pass --docs-root')
      process.exit(1)
    }
    if (docsRoot) {
      const { buildDocsResolverContext, describeResolverContext, convertDocsLinksInFile, formatDocsLinkReport } = require('../cli-utils/docs-links-to-xrefs.js')
      let linkContext
      try {
        linkContext = await buildDocsResolverContext(docsRoot, { lenders })
      } catch (err) {
        console.error(`Error: Cannot map docs URLs to xrefs: ${err.message}`)
        process.exit(1)
      }
      console.log(describeResolverContext(linkContext, docsRoot))
      console.log(formatDocsLinkReport(convertDocsLinksInFile(opts.output, linkContext), opts.output, linkContext))
    } else {
      console.warn('⚠️ No docs checkout to map against (pass --docs-root); docs.redpanda.com URLs are left as written.')
    }

    if (tmpSrc) fs.rmSync(tmpSrc, { recursive: true, force: true })
    fs.rmSync(configTmp, { recursive: true, force: true })

    console.log(`Done: CRD docs generated at ${opts.output}`)
    if (inDocs) {
      console.log(`ℹ️ Don't forget to commit your changes on branch '${docsBranch}'.`)
    }
  })

/**
 * generate bundle-openapi
 *
 * @description
 * Bundles Redpanda's OpenAPI specification fragments into complete, usable OpenAPI 3.1 documents
 * for both Admin API and Connect API. Clones the Redpanda repository at a specified version,
 * collects OpenAPI fragments that are distributed throughout the codebase (alongside endpoint
 * implementations), uses Buf and Redocly CLI to bundle and validate the specifications, and
 * generates separate complete OpenAPI files for each API surface. The resulting specifications
 * can be used for API documentation, client SDK generation, or API testing tools.
 *
 * The Schema Registry and HTTP Proxy APIs have no protos. For the schema-registry and
 * http-proxy surfaces, the command stitches the Swagger 2.0 JSON fragments in
 * src/v/pandaproxy/api/api-doc/ into one spec, the same way the broker builds the document
 * it serves at GET /v1. These surfaces do not need Buf or a bundler.
 *
 * @why
 * Redpanda's API documentation is defined as OpenAPI fragments alongside the C++ implementation
 * code. This keeps API docs close to code and ensures they stay in sync, but it means the
 * specification is fragmented across hundreds of files. Users need complete OpenAPI specifications
 * for tooling (Swagger UI, Postman, client generators). This automation collects all fragments,
 * bundles them into valid OpenAPI 3.1 documents, and validates the result. It's the only way
 * to produce accurate, complete API specifications that match a specific Redpanda version.
 *
 * @example
 * # Bundle both Admin and Connect APIs
 * npx doc-tools generate bundle-openapi \
 *   --tag v25.3.1 \
 *   --surface both
 *
 * # Bundle only Admin API
 * npx doc-tools generate bundle-openapi \
 *   --tag v25.3.1 \
 *   --surface admin
 *
 * # Use custom output paths
 * npx doc-tools generate bundle-openapi \
 *   --tag v25.3.1 \
 *   --surface both \
 *   --out-admin api/admin-api.yaml \
 *   --out-connect api/connect-api.yaml
 *
 * # Use major version for Admin API version field
 * npx doc-tools generate bundle-openapi \
 *   --tag v25.3.1 \
 *   --surface admin \
 *   --use-admin-major-version
 *
 * # Stitch the Schema Registry API spec
 * npx doc-tools generate bundle-openapi \
 *   --tag v26.3.1 \
 *   --surface schema-registry \
 *   --out-schema-registry schema-registry/schema-registry.json
 *
 * # Full workflow: generate API specs for new release
 * VERSION=$(npx doc-tools get-redpanda-version)
 * npx doc-tools generate bundle-openapi --tag $VERSION --surface both
 *
 * @requirements
 * - Git to clone the streaming-enterprise repository
 * - A GitHub token (resolved from GIT_CREDENTIALS, REDPANDA_GITHUB_TOKEN, ACTIONS_BOT_TOKEN, GITHUB_TOKEN, VBOT_GITHUB_API_TOKEN, or GH_TOKEN, in that priority order) with
 *   access to redpanda-data/streaming-enterprise, which is private
 * - Buf tool (automatically installed via npm), for the admin and connect surfaces only
 * - Redocly CLI or vacuum for OpenAPI bundling (automatically detected), for the admin and connect surfaces only
 * - Internet connection to clone repository
 * - Sufficient disk space for repository clone (~2GB)
 */
automation
  .command('bundle-openapi')
  .description('Bundle Redpanda OpenAPI fragments for the admin and connect APIs, or stitch the Swagger specs for the Schema Registry and HTTP Proxy APIs. Requires either --tag or --branch.')
  .option('-t, --tag <tag>', 'Git tag for released content')
  .option('-b, --branch <branch>', 'Branch name for in-progress content')
  .option('--repo <url>', 'Repository URL. The default is a private repo, so requires a GitHub token (resolved from GIT_CREDENTIALS, REDPANDA_GITHUB_TOKEN, ACTIONS_BOT_TOKEN, GITHUB_TOKEN, VBOT_GITHUB_API_TOKEN, or GH_TOKEN, in that priority order)', 'https://github.com/redpanda-data/streaming-enterprise.git')
  .addOption(new Option('-s, --surface <surface>', 'Which API surfaces to bundle ("both" means admin and connect)').choices(['admin', 'connect', 'schema-registry', 'http-proxy', 'both']).makeOptionMandatory())
  .option('--out-admin <path>', 'Output path for admin API', 'admin/redpanda-admin-api.yaml')
  .option('--out-connect <path>', 'Output path for connect API', 'connect/redpanda-connect-api.yaml')
  .option('--out-schema-registry <path>', 'Output path for Schema Registry API', 'schema-registry/schema-registry.json')
  .option('--out-http-proxy <path>', 'Output path for HTTP Proxy API', 'http-proxy/http-proxy.json')
  .option('--admin-major <string>', 'Admin API major version', 'v2.0.0')
  .option('--use-admin-major-version', 'Use admin major version for info.version instead of git tag', false)
  .option('--quiet', 'Suppress logs', false)
  .action(async (options) => {
    if (!options.tag && !options.branch) {
      console.error('Error: Either --tag or --branch must be specified')
      process.exit(1)
    }
    if (options.tag && options.branch) {
      console.error('Error: Cannot specify both --tag and --branch')
      process.exit(1)
    }

    const gitRef = options.tag || options.branch
    requireCmd('git', 'Install Git: https://git-scm.com/downloads')

    // Only the proto surfaces need buf and a bundler
    const { PROTO_SURFACES } = require('../tools/bundle-openapi.js')
    if (options.surface === 'both' || PROTO_SURFACES.includes(options.surface)) {
      requireCmd('buf', 'buf should be automatically available after npm install')

      try {
        const { detectBundler } = require('../tools/bundle-openapi.js')
        detectBundler(true)
      } catch (err) {
        fail(err.message)
      }
    }

    try {
      const { bundleOpenAPI } = require('../tools/bundle-openapi.js')
      await bundleOpenAPI({
        tag: gitRef,
        repo: options.repo,
        surface: options.surface,
        outAdmin: options.outAdmin,
        outConnect: options.outConnect,
        outSchemaRegistry: options.outSchemaRegistry,
        outHttpProxy: options.outHttpProxy,
        adminMajor: options.adminMajor,
        useAdminMajorVersion: options.useAdminMajorVersion,
        quiet: options.quiet
      })
    } catch (err) {
      console.error(`Error: ${err.message}`)
      process.exit(err.message.includes('Validation failed') ? 2 : 1)
    }
  })

/**
 * @description Update the Redpanda Connect version attribute in antora.yml by fetching
 * the latest release tag from GitHub or using a specified version.
 * @why Use this command before generating Connect connector docs to ensure the version
 * attribute is current. It updates the latest-connect-version attribute automatically.
 * @example
 * # Update to the latest version from GitHub
 * npx doc-tools generate update-connect-version
 *
 * # Update to a specific version
 * npx doc-tools generate update-connect-version --connect-version 4.50.0
 * @requirements None (uses GitHub API).
 */
automation
  .command('update-connect-version')
  .description('Update the Redpanda Connect version in antora.yml')
  .option('-v, --connect-version <version>', 'Specific Connect version (default: fetch latest from GitHub)')
  .action(async (options) => {
    const GetLatestConnectTag = require('../extensions/version-fetcher/get-latest-connect')

    try {
      let version

      if (options.connectVersion) {
        version = options.connectVersion.replace(/^v/, '')
        console.log(`Updating to specified Connect version: ${version}`)
      } else {
        console.log('Fetching latest Connect version from GitHub...')
        const octokit = require('../cli-utils/octokit-client')
        const tag = await GetLatestConnectTag(octokit, 'redpanda-data', 'connect')
        // The fetcher logs and returns null on failure; never write that into antora.yml.
        if (!tag) throw new Error('could not fetch the latest Connect release from GitHub')
        version = String(tag).replace(/^v/, '')
        console.log(`Latest Connect version: ${version}`)
      }

      const currentVersion = getAntoraValue('asciidoc.attributes.latest-connect-version')

      if (currentVersion === version) {
        console.log(`✓ Already at version ${version}`)
        return
      }

      setAntoraValue('asciidoc.attributes.latest-connect-version', version)
      console.log(`Done: Updated latest-connect-version from ${currentVersion} to ${version}`)
      console.log('')
      console.log('Next steps:')
      console.log('  1. Run: npx doc-tools generate rpcn-connector-docs --fetch-connectors')
      console.log('  2. Review and commit the changes')
    } catch (err) {
      console.error(`Error: Failed to update Connect version: ${err.message}`)
      process.exit(1)
    }
  })

/**
 * generate kapa-source-groups
 *
 * @description
 * Reads the source-group tree and the per-source group assignments from Kapa's ingestion API
 * and writes a mapping from each docs URL version segment to the Kapa source group that scopes
 * retrieval to that version. Consumers pass the group id as `sourceGroupIdsInclude` (Agent SDK),
 * `sourceGroupIDsInclude` (Chat SDK, note the capital ID) or `_meta.source_group_ids_include`
 * (hosted MCP server).
 *
 * The mapping is keyed on the URL segment, not Antora's page.version, because the two disagree
 * for the latest release: latest_version_segment: 'current' publishes 26.2 at
 * /streaming/current/ while page.version reads 26.2.
 *
 * This command only ever reads from Kapa. Kapa publishes no write API ("we do not provide an API
 * endpoint for uploading or managing sources"), so the groups and their source assignments are
 * created by hand in the Kapa dashboard under Sources > Manage groups. Run this afterwards to
 * record what is there.
 *
 * Refuses rather than writing a misleading mapping when: no groups exist, no group has children,
 * any version group has no sources assigned, or --default-segment is not one of the groups. An
 * empty version group is worse than no group, because scoping a query to it returns only the
 * global sources and the reader silently gets no version-specific content.
 *
 * @why
 * Kapa indexes one separately crawled source per published docs version. Without retrieval
 * scoping a reader gets answers drawn from any of them: a measured call for "What is a Redpanda
 * topic partition?" returned 12 sections, six of which were the same get-started/architecture
 * page at six different versions. Source groups fix that at retrieval time, but the group UUIDs
 * live in Kapa while the version list lives in Antora, so something has to join the two. Because
 * a new docs version appears with no file change in docs-site (the playbook globs branches: v/*),
 * a hand-maintained mapping goes stale silently; generating it and diff-checking the result in CI
 * is what makes drift loud.
 *
 * @example
 * # Write the mapping to its default location
 * export KAPA_API_KEY=... KAPA_PROJECT_ID=...
 * npx doc-tools generate kapa-source-groups
 *
 * # Preview without writing
 * npx doc-tools generate kapa-source-groups --dry-run
 *
 * # Scope unversioned pages to something other than "current"
 * npx doc-tools generate kapa-source-groups --default-segment 26.1
 *
 * # Disambiguate when more than one group has children
 * npx doc-tools generate kapa-source-groups --parent-group Streaming
 *
 * @requirements
 * - Kapa API key and project ID, set via KAPA_API_KEY and KAPA_PROJECT_ID
 * - Create the key in the Kapa platform under Configuration > API Keys; the project ID is the
 *   UUID in the dashboard URL (https://app.kapa.ai/<project-id>)
 * - The parent group and its version sub groups must already exist in Kapa, with each version
 *   group holding at least one source
 * - Internet connection to reach https://api.kapa.ai
 */
automation
  .command('kapa-source-groups')
  .description('Generate the docs version segment to Kapa source group mapping from Kapa\'s ingestion API')
  .option('--output <file>', 'Output file (relative to repo root, must stay inside the repository)', 'docs-data/kapa-source-groups.json')
  .option('--default-segment <segment>', 'Segment used for pages with no version of their own', 'current')
  .option('--parent-group <name>', 'Restrict to one parent group by name (default: the only group that has children)')
  .option('--dry-run', 'Print output to stdout instead of writing file')
  .action(async (options) => {
    const { generateKapaSourceGroups } = require('../tools/kapa-source-groups/generate-kapa-source-groups.js')
    const { requireKapaCredentials } = require('../cli-utils/kapa-credentials')

    try {
      const repoRoot = findRepoRoot()
      // resolveInsideRepo for the same reason every other generator uses it: this
      // command is reachable from the MCP server, where a write option that escapes
      // the repo is a write-anywhere primitive.
      const absOutput = options.dryRun ? undefined : resolveInsideRepo(repoRoot, options.output, '--output')

      // Fail loud on a missing credential rather than emitting an empty mapping:
      // unauthenticated would look identical to "Kapa has no source groups", and the
      // drift check would then report false drift forever.
      const { apiKey, projectId } = requireKapaCredentials()

      const out = await generateKapaSourceGroups({
        apiKey,
        projectId,
        defaultSegment: options.defaultSegment,
        parentGroupName: options.parentGroup,
      })

      if (options.dryRun) {
        process.stdout.write(out)
        return
      }

      fs.mkdirSync(path.dirname(absOutput), { recursive: true })
      fs.writeFileSync(absOutput, out, 'utf8')
      const segments = Object.keys(JSON.parse(out).segments)
      console.log(`Done: Wrote ${absOutput} (${segments.length} version segments: ${segments.join(', ')})`)
    } catch (err) {
      console.error(`Error: Failed to generate Kapa source groups: ${err.message}`)
      process.exit(1)
    }
  })

const validation = new Command('validate').description('Validate docs data against internal sources of truth')

/**
 * validate rpk-overrides
 *
 * @description
 * Validates the rpk-overrides.json file against the JSON schema and checks for common issues:
 * - Schema compliance (required fields, valid types)
 * - Valid $ref references (no broken or circular refs)
 * - Valid command paths (compared against actual rpk command tree)
 * - Valid admonition locations (after_flags, after_usage, etc.)
 * - Valid platform values (linux, darwin, windows)
 *
 * @why
 * Catching override errors early prevents broken documentation. This command lets writers
 * validate their changes before generation, avoiding cryptic errors during the build process.
 *
 * @example
 * # Validate overrides with default paths
 * npx doc-tools validate rpk-overrides
 *
 * # Validate against a specific rpk tree (for complete command path validation)
 * npx doc-tools validate rpk-overrides --tree docs-data/rpk-v26.2.0.json
 *
 * # Validate a custom overrides file
 * npx doc-tools validate rpk-overrides --overrides my-overrides.json
 *
 * # Strict mode - exit with error code on validation failures
 * npx doc-tools validate rpk-overrides --strict
 *
 * @requirements
 * - rpk-overrides.schema.json in docs-data/
 */
validation
  .command('rpk-overrides')
  .description('Validate rpk-overrides.json against schema and check for common issues')
  .option('--overrides <path>', 'Path to overrides JSON file', 'docs-data/rpk-overrides.json')
  .option('--tree <path>', 'Path to rpk tree JSON file for command path validation (e.g., docs-data/rpk-v26.2.0.json)')
  .option('--strict', 'Exit with error code on validation failures')
  .action((options) => {
    try {
      const { loadAndValidateOverrides } = require('../tools/rpk-docs/validate-overrides.js')
      const repoRoot = findRepoRoot()
      const overridesPath = path.resolve(repoRoot, options.overrides)

      // Load tree if provided for command path validation
      let commandTree = null
      if (options.tree) {
        const treePath = path.resolve(repoRoot, options.tree)
        if (!fs.existsSync(treePath)) {
          console.error(`Error: Tree file not found: ${treePath}`)
          process.exit(1)
        }
        const treeData = JSON.parse(fs.readFileSync(treePath, 'utf8'))
        // raw_tree is the help as rpk prints it. tree has overrides applied
        // (excluded flags removed), so flag and redundancy checks need raw_tree.
        commandTree = treeData.raw_tree || treeData.tree || treeData
      }

      console.log(`Validating: ${overridesPath}`)
      if (commandTree) {
        console.log(`Comparing against tree from: ${options.tree}`)
      } else {
        console.log('Note: Skipping command path validation (no --tree provided)')
      }
      console.log('')

      const { overrides, validation } = loadAndValidateOverrides(overridesPath, commandTree)

      if (!overrides) {
        console.error('Error: Could not load overrides file')
        process.exit(1)
      }

      // Print results
      console.log('=' .repeat(60))
      console.log('VALIDATION RESULTS')
      console.log('='.repeat(60))

      if (validation.errors.length === 0 && validation.warnings.length === 0) {
        console.log('✓ No issues found')
      } else {
        console.log(validation.format())
      }

      console.log('='.repeat(60))
      console.log(`Errors: ${validation.errors.length}`)
      console.log(`Warnings: ${validation.warnings.length}`)
      console.log('='.repeat(60))

      // Exit with appropriate code
      if (options.strict && !validation.valid) {
        console.log('\n✗ Validation failed (strict mode)')
        process.exit(1)
      } else if (validation.valid) {
        console.log('\n✓ Validation passed')
        process.exit(0)
      } else {
        console.log('\n⚠ Validation completed with errors (use --strict to fail)')
        process.exit(0)
      }
    } catch (err) {
      console.error(`Error: ${err.message}`)
      process.exit(1)
    }
  })


/**
 * @description Checks the enterprise features registry (the shared component's
 * enterprise-features.yml in the docs repo) against the internal sources of
 * truth: the license_required_feature enum and config::enterprise<> property
 * wrappers in redpanda core, the enterprise plugins in connect info.csv, and
 * the hand-maintained disable-enterprise-features.adoc table.
 * Exit codes: 0 clean, 1 drift found (error or needs-human findings), 2 execution error.
 *
 * @why A feature must only be documented as enterprise under its approved
 * external name. This check catches new license-gated features in core that
 * have no registry entry yet, registry pointers that no longer match core,
 * and registry connect-plugin entries that no longer match info.csv.
 *
 * @example
 * # Check everything against the default remote sources
 * npx doc-tools validate enterprise-features
 *
 * # Check a local registry file (for example, in docs repo CI)
 * npx doc-tools validate enterprise-features --registry shared/modules/ROOT/partials/enterprise-features.yml
 *
 * # Regenerate the rpk name-mapping partial
 * npx doc-tools validate enterprise-features --write-mapping modules/get-started/partials/licensing/feature-name-mapping.adoc
 *
 * @requirements
 * Network access to raw.githubusercontent.com for any source not supplied
 * with a local path option.
 */
validation
  .command('enterprise-features')
  .description('Check the enterprise features registry against core, connect, and docs sources of truth')
  .option('--registry <path>', 'Local path to enterprise-features.yml (default: fetch from docs repo main)')
  .option('--tag <ref>', 'Redpanda git ref for the core headers', 'dev')
  .option('--connect-ref <ref>', "Connect git ref for info.csv ('latest' resolves the newest release tag; the registry documents released state)", 'latest')
  .option('--docs-ref <ref>', 'Docs repo git ref for remote fetches', 'main')
  .option('--disable-page <path>', 'Local path to disable-enterprise-features.adoc (default: fetch from docs repo)')
  .option('--properties <path>', 'Local path to a generated cluster-properties JSON; enables existence checks for gating properties')
  .option('--skip-connect', 'Skip the connect check (info.csv is not fetched, so registry connect-plugin entries go unverified)')
  .option('--format <format>', 'Output format: text or json', 'text')
  .option('--write-mapping <path>', 'Write the internal-to-external name mapping partial to this path')
  .action(async (options) => {
    const { runChecks, buildMappingPartial } = require('../tools/enterprise-features/verify')
    // Fetch wiring (GitHub auth, rejected-token retry, transient-failure
    // retries, --skip-connect short-circuits) lives in
    // cli-utils/enterprise-sources so it is testable without a network.
    const { loadEnterpriseSources } = require('../cli-utils/enterprise-sources')

    try {
      const { registryYaml, coreHeader, configurationHeader, infoCsv, connectRef, disablePage, failedSources } =
        await loadEnterpriseSources(options)

      let allPropertyNames
      if (options.properties) {
        const propertyData = JSON.parse(fs.readFileSync(path.resolve(options.properties), 'utf8'))
        allPropertyNames = Object.keys(propertyData.properties || propertyData)
      }

      const { findings, features, enumValues } = runChecks({
        registryYaml,
        coreHeader,
        configurationHeader,
        infoCsv,
        connectRef,
        disablePage,
        allPropertyNames,
      })
      findings.push(...failedSources)

      if (options.writeMapping) {
        const partial = buildMappingPartial(features, enumValues)
        fs.mkdirSync(path.dirname(path.resolve(options.writeMapping)), { recursive: true })
        fs.writeFileSync(path.resolve(options.writeMapping), `${partial}\n`)
        console.log(`Wrote name mapping partial to ${options.writeMapping}`)
      }

      const drift = findings.filter((f) => f.level === 'error' || f.level === 'needs-human')
      if (options.format === 'json') {
        console.log(JSON.stringify({ findings, drift: drift.length > 0 }, null, 2))
      } else {
        for (const level of ['error', 'needs-human', 'info']) {
          for (const f of findings.filter((entry) => entry.level === level)) {
            console.log(`${level.toUpperCase()} [${f.check}] ${f.message}`)
          }
        }
        console.log(drift.length ? `\n${drift.length} finding(s) need attention.` : '\nRegistry is in sync with all checked sources.')
      }
      process.exit(drift.length ? 1 : 0)
    } catch (err) {
      console.error(`Error: ${err.message}`)
      process.exit(2)
    }
  })

/**
 * validate property-overrides
 *
 * @description
 * Validates docs-data/property-overrides.json against its JSON Schema:
 * unknown keys (a typo that would otherwise be silently dropped by the
 * extractor), and the see_also shape (a plain string, or an object naming
 * exactly one of cloud_only/self_managed_only).
 *
 * @why
 * property-overrides.json has no catch-all pass-through when an override
 * targets an existing property — an unrecognized key like the typo
 * `acceptable_values` (the generated-only field is `acceptable_values`, but
 * the override key the extractor reads is `accepted_values`) is silently
 * ignored rather than erroring. This check catches that class of mistake
 * before generation, the same way `validate rpk-overrides` does for rpk.
 *
 * @example
 * # Validate overrides with the default path
 * npx doc-tools validate property-overrides
 *
 * # Validate a custom overrides file
 * npx doc-tools validate property-overrides --overrides my-overrides.json
 *
 * # Strict mode - exit with error code on validation failures
 * npx doc-tools validate property-overrides --strict
 *
 * @requirements
 * - property-overrides.schema.json in docs-data/
 */
validation
  .command('property-overrides')
  .description('Validate property-overrides.json against its schema')
  .option('--overrides <path>', 'Path to overrides JSON file', 'docs-data/property-overrides.json')
  .option('--strict', 'Exit with error code on validation failures')
  .action((options) => {
    try {
      const { loadAndValidateOverrides } = require('../tools/property-extractor/validate-overrides.js')
      const repoRoot = findRepoRoot()
      const overridesPath = path.resolve(repoRoot, options.overrides)

      console.log(`Validating: ${overridesPath}`)
      console.log('')

      const { overrides, validation: result } = loadAndValidateOverrides(overridesPath)

      if (!overrides) {
        console.error('Error: Could not load overrides file')
        process.exit(1)
      }

      console.log('='.repeat(60))
      console.log('VALIDATION RESULTS')
      console.log('='.repeat(60))

      if (result.errors.length === 0 && result.warnings.length === 0) {
        console.log('✓ No issues found')
      } else {
        console.log(result.format())
      }

      console.log('='.repeat(60))
      console.log(`Errors: ${result.errors.length}`)
      console.log(`Warnings: ${result.warnings.length}`)
      console.log('='.repeat(60))

      if (options.strict && !result.valid) {
        console.log('\n✗ Validation failed (strict mode)')
        process.exit(1)
      } else if (result.valid) {
        console.log('\n✓ Validation passed')
        process.exit(0)
      } else {
        console.log('\n⚠ Validation completed with errors (use --strict to fail)')
        process.exit(0)
      }
    } catch (err) {
      console.error(`Error: ${err.message}`)
      process.exit(1)
    }
  })

/**
 * lint-strings
 *
 * @description
 * Deterministic lint for user-facing doc strings embedded in engineering
 * source code (property descriptions, metric help strings, ...). These
 * strings ship verbatim to docs.redpanda.com, so this command surfaces
 * quality problems (empty descriptions, broken markup, name-echo
 * tautologies, convention drift) at write time, with exact file:line spans
 * for each declaration.
 *
 * @why
 * The docs team currently patches bad source strings after the fact via
 * override files. Linting where engineers write the strings - including a
 * declaration-anchored --diff mode for PR reviews - retires that drift debt.
 *
 * @example
 * # Lint all supported surfaces in a local redpanda checkout
 * npx doc-tools lint-strings --repo ~/redpanda
 *
 * # Lint only properties, machine-readable
 * npx doc-tools lint-strings --repo ~/redpanda --surface properties --format json
 *
 * # PR mode: only declarations whose span intersects the diff
 * npx doc-tools lint-strings --repo ~/redpanda --diff origin/dev
 *
 * # List every rule with its reason and the standard it enforces
 * npx doc-tools lint-strings --list-rules --surface rpk
 */
programCli
  .command('lint-strings')
  .description('Lint user-facing doc strings embedded in engineering source code (properties, metrics, ...)')
  .option('--repo <path>', 'Path to an existing engineering checkout (for example, a local redpanda clone). Nothing is cloned. Required unless --list-rules is set.')
  // Read off the registry rather than restated here: a hardcoded list silently
  // went stale the moment a surface was added.
  .option('--surface <list>', `Comma-separated surfaces to lint (default: all registered). Registered: ${Object.keys(require('../tools/lint-strings').SURFACES).join(', ')}`)
  .option('--diff <base>', 'Declaration-anchored diff mode: lint only declarations whose full span intersects lines changed in <base>...HEAD, and report a finding a rule can place on a source line only when that line changed')
  .option('--format <format>', 'Output format: human or json', 'human')
  .option('--skip-rules <list>', 'Comma-separated rule ids to skip')
  .option('--only-rules <list>', 'Comma-separated rule ids to run exclusively')
  .option('--reviewed <file>', 'Diff mode: skip declarations whose fingerprint is listed in <file> (already reviewed on an earlier push)')
  .option('--closed <file>', 'Diff mode: declaration keys a review on this PR already closed (one per line). A touched declaration with one of these keys is not reviewed again and is reported under summary.closedChangedDeclarations')
  .option('--reviewer-comments <file>', 'Diff mode: skip declarations whose text a human reviewer wrote in one of the comment bodies in <file> (a JSON array of strings)')
  .option('--strict', 'Exit 1 when any error-severity finding exists (default: always exit 0 - suggest, never block)')
  .option('--list-rules', 'Print every rule (id, surfaces, severity, description, why, standard) and exit. Honors --surface and --format.')
  .action((options, command) => {
    // --repo stays required for a lint run; only --list-rules runs without it.
    if (!options.listRules && !options.repo) command.error("error: required option '--repo <path>' not specified")
    const { runCli } = require('../tools/lint-strings')
    runCli(options)
  })

/**
 * detect-enterprise-gating
 *
 * @description
 * Find enterprise gating changes in a Redpanda core diff that no doc string
 * announces: a value added to or removed from license_required_feature in
 * src/v/features/enterprise_features.h, a property wrapped in or unwrapped
 * from config::enterprise<> in src/v/config/configuration.h, or a changed
 * restricted value of an enterprise<> property in
 * src/v/config/configuration.cc. Prints them as a
 * doc-impact report, the JSON the doc-strings review dispatches to the docs
 * team's Jira router, so a licensing change reaches a DOC ticket even when
 * the review has no doc string to look at.
 *
 * @example
 * npx doc-tools detect-enterprise-gating --repo . --diff origin/dev
 *
 * @exit 0 always: `{"findings":[]}` means nothing to report. Errors from git
 * print to stderr and still exit 0 with an empty report, so a caller's
 * fail-open gate stays closed rather than red.
 */
programCli
  .command('detect-enterprise-gating')
  .description('Find enterprise gating changes (license_required_feature values, config::enterprise<> wrappers and restricted values, inline license checks) in a core diff and print them as a doc-impact report')
  .requiredOption('--repo <path>', 'Path to a Redpanda core checkout. Nothing is cloned.')
  .requiredOption('--diff <base>', 'Base ref: changes in <base>...HEAD are inspected')
  .option('--format <format>', 'Output format: json or human', 'json')
  .option('--exclude <file>', 'File of already-dispatched findings, one "name change_kind" per line, to leave out of the report')
  .action((options) => {
    const { spawnSync } = require('child_process')
    const { detectGatingChanges, buildDocImpact, withoutSent, enterprisePropertyNames, ENUM_HEADER, CONFIG_HEADER, CONFIG_SOURCE, SOURCE_ROOT } = require('../tools/enterprise-features/detect-gating-changes')
    const empty = { findings: [] }
    const result = spawnSync('git', ['diff', '--no-color', '--no-ext-diff', `${options.diff}...HEAD`, '--', ENUM_HEADER, CONFIG_HEADER, CONFIG_SOURCE, `${SOURCE_ROOT}*.cc`, `${SOURCE_ROOT}*.h`], {
      cwd: options.repo, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024
    })
    if (result.status !== 0) {
      console.error(`git diff ${options.diff}...HEAD failed in ${options.repo}: ${(result.stderr || '').trim()}`)
      console.log(JSON.stringify(empty))
      return
    }
    // A configuration.cc change is tied to an enterprise property through
    // the header at HEAD. Without it, header and enum changes still report.
    const header = spawnSync('git', ['show', `HEAD:${CONFIG_HEADER}`], { cwd: options.repo, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    if (header.status !== 0) console.error(`git show HEAD:${CONFIG_HEADER} failed in ${options.repo}; configuration.cc changes are not checked: ${(header.stderr || '').trim()}`)
    const enterpriseNames = header.status === 0 ? enterprisePropertyNames(header.stdout) : []
    let findings = detectGatingChanges(result.stdout, { enterpriseNames })
    if (options.exclude) {
      try {
        findings = withoutSent(findings, fs.readFileSync(options.exclude, 'utf8'))
      } catch (err) {
        console.error(`Could not read ${options.exclude}; nothing excluded: ${err.message}`)
      }
    }
    const report = buildDocImpact(findings) || empty
    if (options.format === 'human') {
      if (findings.length === 0) { console.log('No enterprise gating changes.'); return }
      for (const f of findings) console.log(`${f.change_kind}: ${f.name}`)
      return
    }
    console.log(JSON.stringify(report, null, 2))
  })

/**
 * detect-install-pack-changes
 *
 * @description
 * Find the changes to Redpanda Cloud install packs (cloudv2
 * install-pack/<major>.<minor>.yml) that Cloud users see: a property added to
 * or removed from what they can set or read, a new release line, or a
 * Redpanda or Redpanda SQL minor version change. Prints them as a doc-impact
 * report. Feature flag and config profile changes are written to
 * --notes-output for the review's model to judge, not reported.
 *
 * @example
 * npx doc-tools detect-install-pack-changes --repo . --diff origin/main
 *
 * @exit 0 always: `{"findings":[]}` means nothing to report, including when
 * git fails (the error goes to stderr).
 */
programCli
  .command('detect-install-pack-changes')
  .description('Find user-visible Redpanda Cloud install-pack changes (customer-managed and read-only properties, release lines, Redpanda versions) in a cloudv2 diff and print them as a doc-impact report')
  .requiredOption('--repo <path>', 'Path to a cloudv2 checkout. Nothing is cloned.')
  .requiredOption('--diff <base>', 'Base ref: changes in <base>...HEAD are inspected')
  .option('--format <format>', 'Output format: json or human', 'json')
  .option('--exclude <file>', 'File of already-dispatched findings, one "name change_kind" per line, to leave out of the report')
  .option('--notes-output <file>', 'Write feature flag and config profile changes here, one line each, for the model')
  .action((options) => {
    const { spawnSync } = require('child_process')
    const { detectInstallPackChanges, buildDocImpact, PACK_PATH } = require('../tools/install-pack-changes')
    const { withoutSent } = require('../tools/enterprise-features/detect-gating-changes')
    const empty = { findings: [] }
    const git = (args) => spawnSync('git', args, { cwd: options.repo, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    // <base>...HEAD compares HEAD with the merge base, so the base side of
    // each file is read there too.
    const mb = git(['merge-base', options.diff, 'HEAD'])
    const names = git(['diff', '--no-color', '--name-status', '--no-renames', `${options.diff}...HEAD`, '--', 'install-pack/'])
    if (mb.status !== 0 || names.status !== 0) {
      console.error(`git diff ${options.diff}...HEAD failed in ${options.repo}: ${((mb.stderr || '') + (names.stderr || '')).trim()}`)
      console.log(JSON.stringify(empty))
      return
    }
    const base = mb.stdout.trim()
    const show = (ref, path) => {
      const r = git(['show', `${ref}:${path}`])
      return r.status === 0 ? r.stdout : null
    }
    const packs = []
    for (const line of names.stdout.split('\n')) {
      const [status, path] = line.split('\t')
      if (!path || !PACK_PATH.test(path)) continue
      packs.push({
        path,
        base: status === 'A' ? null : show(base, path),
        head: status === 'D' ? null : show('HEAD', path)
      })
    }
    let { findings, notes } = detectInstallPackChanges(packs)
    if (options.exclude) {
      try {
        findings = withoutSent(findings, fs.readFileSync(options.exclude, 'utf8'))
      } catch (err) {
        console.error(`Could not read ${options.exclude}; nothing excluded: ${err.message}`)
      }
    }
    if (options.notesOutput) {
      try {
        fs.writeFileSync(options.notesOutput, notes.length ? notes.join('\n') + '\n' : '')
      } catch (err) {
        console.error(`Could not write ${options.notesOutput}: ${err.message}`)
      }
    }
    if (options.format === 'human') {
      if (findings.length === 0 && notes.length === 0) { console.log('No user-visible install-pack changes.'); return }
      for (const f of findings) console.log(`${f.change_kind}: ${f.name}`)
      for (const n of notes) console.log(`note: ${n}`)
      return
    }
    console.log(JSON.stringify(buildDocImpact(findings) || empty, null, 2))
  })

/**
 * declared-changes
 *
 * @description
 * Read the user-facing change a PR author declares in the PR description:
 * the UX Changes section, the User impact and why section, and Release Notes
 * sub-sections other than Bug Fixes. Prints whether anything is declared,
 * which sections declare it, and a hash of the text, and writes the text to
 * a file for the doc-strings review to read. A PR whose diff changes no doc
 * string still reaches the review's published-content check this way.
 *
 * @example
 * npx doc-tools declared-changes --body-file pr-body.md --output pr-notes.md
 *
 * @exit 0 always: `{"declared":false}` means nothing is declared, including
 * when the body file cannot be read.
 */
programCli
  .command('declared-changes')
  .description('Read the user-facing change a PR description declares (UX Changes, User impact and why, and non-bug-fix Release Notes) and print it as JSON')
  .requiredOption('--body-file <file>', 'File holding the PR description')
  .option('--output <file>', 'Write the declared text here when anything is declared')
  .action((options) => {
    const { declaredChanges } = require('../tools/declared-changes')
    let body
    try {
      body = fs.readFileSync(options.bodyFile, 'utf8')
    } catch (err) {
      console.error(`Could not read ${options.bodyFile}; nothing declared: ${err.message}`)
      console.log(JSON.stringify({ declared: false, sections: [], hash: null }))
      return
    }
    const result = declaredChanges(body)
    if (result.declared && options.output) fs.writeFileSync(options.output, result.text)
    console.log(JSON.stringify({ declared: result.declared, sections: result.sections, hash: result.hash }))
  })

/**
 * build-review
 *
 * @description
 * Builds the one PR review the doc-strings review workflow posts per run,
 * from the findings.json its model writes and the lint report it ran on:
 * one inline comment per issue, style findings kept for the job summary,
 * declarations already reviewed on the PR never commented on again, lines
 * mapped from the merge commit to the PR head and checked against the PR's
 * hunks, and every suggestion re-linted before it is posted. Writes
 * review.json, review-fallback.json (every comment in the body, for a 422),
 * keys.txt and summary.md, and prints what it decided as one JSON line. A
 * missing or unreadable findings.json exits 1 and closes nothing.
 *
 * @why
 * The model only writes findings.json. How many comments a run posts, where
 * they anchor, and which declarations it closes are decided here,
 * mechanically, and the eval runs the same code the workflow does.
 *
 * @example
 * # What the doc-strings review runs after its Claude step
 * npx doc-tools build-review --findings findings.json --lint lint-findings.json \
 *   --closed closed.txt --base "$BASE" --head-sha "$HEAD_SHA" \
 *   --self-check-base "$BASE" --out-dir "$RUNNER_TEMP/review"
 */
programCli
  .command('build-review')
  .description('Build the doc-strings PR review (one comment per issue) from the review model\'s findings.json')
  .requiredOption('--findings <file>', 'findings.json the review model wrote (a missing or unreadable file exits 1 and closes nothing)')
  .requiredOption('--lint <file>', 'lint-findings.json the review ran on (lint-strings --diff --format json)')
  .option('--repo <path>', 'Checkout the lint ran on', '.')
  .option('--closed <file>', 'Declaration keys already closed on the PR (its markers and the cached keys)')
  .option('--base <ref>', 'Take the PR\'s hunks from git diff <base>...<head-ref>, the commits the lint ran on')
  .option('--pr-files <file>', 'Take the hunks from gh api --paginate repos/OWNER/REPO/pulls/N/files output instead of --base')
  .option('--head-ref <ref>', 'Commit holding the PR head (default: HEAD^2 on a merge commit, otherwise HEAD)')
  .option('--head-sha <sha>', 'PR head SHA, sent as the review\'s commit_id')
  .option('--committable <bool>', 'Carry rewrites in suggestion blocks (true) or text blocks (false)', 'true')
  .option('--style-comments <bool>', 'Also post style-tier findings inline', 'false')
  .option('--self-check-base <ref>', 'Apply every suggestion to a scratch worktree and re-lint against this base; a suggestion that adds a warning loses its block')
  .option('--surface <list>', 'Surfaces for the self-check lint (default: all)')
  .option('--out-dir <dir>', 'Where to write review.json, review-fallback.json, keys.txt and summary.md', '.')
  .action((options) => {
    const { runCli } = require('../tools/doc-strings-review')
    process.exit(runCli(options))
  })

/**
 * doc-impact-recording
 *
 * @description
 * Extracts every redpanda-docs MCP call and its result from a Claude Code
 * transcript (the claude-code-action execution file, or `claude -p
 * --output-format stream-json` output) and writes them as a doc-impact eval
 * recording. Only the tool name, arguments and result content are kept.
 * Writes nothing when the session made no docs calls.
 *
 * @why
 * The doc-impact eval replays docs answers per PR. Answers recorded later
 * come from docs that may already contain the writer's fix, so the eval
 * would score a correct "already documented" as a miss. The doc-strings
 * review saves what the docs server told it at review time, and the eval
 * miner turns that into the item's recording.
 *
 * @example
 * # What the doc-strings review runs after its Claude step
 * npx doc-tools doc-impact-recording --execution-file "$RUNNER_TEMP/claude-execution-output.json" \
 *   --output recording.json --item redpanda-operator-1615 --server-url https://docs.redpanda.com/mcp
 */
programCli
  .command('doc-impact-recording')
  .description('Extract the docs MCP calls from a Claude Code transcript into a doc-impact eval recording')
  .requiredOption('--execution-file <path>', 'Transcript: a JSON array of SDK messages or stream-json lines')
  .requiredOption('--output <path>', 'Recording file to write (not written when there are no docs calls)')
  .option('--item <id>', 'Item id to store in the recording')
  .option('--server <name>', 'MCP server name in the transcript tool names', 'redpanda-docs')
  .option('--server-url <url>', 'URL of that MCP server, stored in the recording')
  .option('--model <name>', 'Model to store (default: the model in the transcript init message)')
  .option('--recorded-at <iso>', 'Timestamp to store (default: now)')
  .action((options) => {
    const { runCli } = require('../tools/doc-impact-recording')
    process.exit(runCli(options))
  })

/**
 * lint-screenshots
 *
 * @description
 * Deterministic checks from the docs screenshot standard, run against the
 * .adoc pages under modules/ in a docs repo: every image macro (block and
 * inline) has alt text, the alt text does not start with "screenshot of" /
 * "image of" / "picture of", and has no unquoted comma (Asciidoctor would
 * split it into width/height); the referenced image file exists and is at
 * most 100KB. Those are errors and exit 1. Warnings (exit 0 unless
 * --warnings-as-errors) cover the rest of the standard: alt text over 125
 * characters, images above the 50KB target, JPEG/WebP where PNG or SVG
 * belongs, captures wider than 1920px, and - in --files mode - changed
 * images nothing references. Commented-out macros are skipped.
 *
 * @why
 * cloud-docs enforced these rules on every PR and its daily screenshot cron
 * with a repo-local script; the other docs repos had nothing. One command
 * in doc-tools lets every docs repo and the shared PR review pipeline run
 * the same checks, so no two jobs disagree about the same 100KB limit.
 *
 * @example
 * # Whole repo (from the docs repo root): what the cloud-docs PR check runs
 * npx doc-tools lint-screenshots
 *
 * # PR mode: only pages changed in the PR, plus pages that use a changed image
 * gh pr diff 123 --name-only > changed.txt
 * npx doc-tools lint-screenshots --files changed.txt --format json --output review-output/screenshot-lint.json
 *
 * # Adopt the stricter items as blocking
 * npx doc-tools lint-screenshots --warnings-as-errors
 */
programCli
  .command('lint-screenshots')
  .description('Lint image macros and image files in a docs repo against the screenshot standard (alt text, size, format, width)')
  .option('--root <path>', 'Docs repo root, the directory that holds modules/ (default: current directory)')
  .option('--files <path>', 'Changed-files list (one repo-relative path per line, for example from `gh pr diff --name-only`): lint only listed .adoc files and pages that reference a listed image')
  .option('--diff <base>', 'Only block on image macros the PR added or changed, and image files it changed, from `git diff <base>...HEAD`; findings already on <base> are warnings')
  .option('--diff-file <path>', 'The same as --diff, from a unified diff file (for example the PR files API patches)')
  .option('--format <format>', 'Output format: human or json', 'human')
  .option('--output <path>', 'Also write the JSON result to this file')
  .option('--max-alt-length <n>', 'Alt text character limit', String(require('../tools/lint-screenshots').DEFAULTS.maxAltLength))
  .option('--max-bytes <n>', 'Image size ceiling in bytes (error above this)', String(require('../tools/lint-screenshots').DEFAULTS.maxBytes))
  .option('--target-bytes <n>', 'Image size target in bytes (warning above this)', String(require('../tools/lint-screenshots').DEFAULTS.targetBytes))
  .option('--max-width <n>', 'Intrinsic image width limit in pixels (warning above this)', String(require('../tools/lint-screenshots').DEFAULTS.maxWidth))
  .option('--warnings-as-errors', 'Exit 1 on warnings too')
  .action((options) => {
    const { runCli } = require('../tools/lint-screenshots')
    runCli(options)
  })

/**
 * check-sources
 *
 * @description
 * Check the `// Source:` comments in AsciiDoc pages. A source comment sits
 * directly above the claim it supports: `// Source: <ref>`, optionally
 * followed by a short exact quote in double quotes and nothing else. The
 * marker is case-insensitive and may carry a parenthesized aside before the
 * colon (`// Source (verified 2026-10-20): <ref>`). A ref is a symbol
 * (`[redpanda-data/]<repo>[@<git-ref>]:<path>#<symbol> "<value>"`: the value
 * must appear within 30 lines of the symbol), a file range
 * (`redpanda-data/<repo>[@<git-ref>]:<path>:<line>[-<line>]`), a pull request or issue
 * (`redpanda-data/<repo>#<n>`), an uppercase Jira key, or an https:// URL. File refs are fetched from GitHub once per
 * repo, ref, and path: the cited lines must exist and the quote must appear
 * in them after whitespace is normalized (when it has moved, the message
 * says where it is now). PR and issue refs must exist; their state (merged,
 * open, closed) is info. A symbol or file ref without @<git-ref> is version-aware:
 * it is checked at the release the page's component version (its antora.yml)
 * documents, resolved like the build's latest-redpanda-tag,
 * latest-console-tag, latest-operator-version, and latest-connect-tag
 * (prerelease: redpanda-beta-tag; a v/* branch: its own antora.yml value or
 * operator line); other repos use the default branch and are reported as
 * unversioned. Jira keys and URLs are checked for syntax only, unless
 * --check-urls. Text after the marker that does not start with a ref (or
 * that is an https URL or a Jira-style key followed by prose, such as
 * `KIP-848 consumer group protocol`) is free-form provenance: an
 * unchecked-note (info), counted in the summary, never an error. The summary
 * counts comments checked, comments failed, and unchecked notes.
 * Errors (exit 1): malformed, missing-file, repo-not-found (a 404 for a
 * classic token with the repo scope), line-out-of-range,
 * quote-not-found, pr-not-found, url-not-found. Warnings (exit 0):
 * unreachable (auth, rate-limit, timeout, or network failure, never a silent
 * pass), no-claim (nothing directly below the comment), and unresolved-version
 * (no release could be resolved for an unpinned ref). symbol-not-found is an error. Exit 2: a --files
 * pattern that matches no .adoc file, or a --diff base git cannot resolve.
 * Fetches run concurrently, time out after 30 seconds, and retry transient
 * failures twice. Comments inside listing, literal,
 * passthrough, and comment blocks are skipped. The GitHub token comes from
 * REDPANDA_GITHUB_TOKEN, ACTIONS_BOT_TOKEN, GITHUB_TOKEN, VBOT_GITHUB_API_TOKEN,
 * GH_TOKEN, GIT_CREDENTIALS, then `gh auth token`.
 *
 * @why
 * A page that paraphrases source code goes stale silently when the code
 * changes. A source comment records where a claim came from; this command
 * proves on every PR that the cited lines still exist and still say it.
 *
 * @example
 * # Pages changed on this branch (what the docs PR check runs)
 * npx doc-tools check-sources --diff origin/main
 *
 * # Specific pages, JSON output
 * npx doc-tools check-sources --files 'modules/{manage,get-started}/pages/*.adoc' --format json
 *
 * # Also HEAD-check cited URLs
 * npx doc-tools check-sources --check-urls
 */
programCli
  .command('check-sources')
  .description('Check that `// Source:` comments in AsciiDoc pages cite GitHub lines, PRs, Jira keys, or URLs that exist and still contain the quoted text; free-form comments are counted as unchecked notes')
  .option('--root <path>', 'Docs repo root (default: current directory)')
  .option('--files <globs>', 'Globs of .adoc files to check, relative to --root (default: modules/**/*.adoc). Repeat the flag or separate globs with commas; commas inside {...} stay in the glob. Each glob must match a file. With --diff, filters the changed files', (value, previous) => (previous || []).concat(value))
  .option('--diff <base>', 'Check only .adoc files changed between the merge base with <base> and HEAD, for example origin/main')
  .option('--format <format>', 'Output format: human or json', 'human')
  .option('--output <path>', 'Also write the JSON result to this file')
  .option('--check-urls', 'HEAD-check https:// URL refs (default: syntax only)')
  .option('--branch <name>', 'Docs branch the pages are on, for version-aware refs: a v/* branch is an older version (default: GITHUB_BASE_REF, GITHUB_REF_NAME, then the checked-out branch)')
  .action(async (options) => {
    const { runCli } = require('../tools/check-sources')
    await runCli(options)
  })

/**
 * check-build-log
 *
 * @description
 * Check an Antora JSON log (`antora --log-format json`): exit 1 when any
 * record is at level error or fatal, and, with --min-pages and --site-dir,
 * when fewer HTML pages were written than expected. Prints a Markdown
 * summary (counts by level, then the error and warning messages grouped and
 * deduplicated, with file and line) for $GITHUB_STEP_SUMMARY. Warnings never
 * fail the check. With --blocking-sources, only errors from those
 * repositories (or with no source) fail it, so a broken page in another
 * content source of the playbook is reported without blocking.
 *
 * @why
 * Antora's --log-failure-level fails the build but explains nothing in a job
 * summary, and cannot catch a build that exits 0 having written no files,
 * which is what Antora does on an unsupported Node version. The Connect docs
 * PR check runs Antora with --log-failure-level=fatal so this command, not
 * Antora, decides.
 *
 * @example
 * npx antora --log-format json --log-failure-level=fatal antora-playbook.yml > build.ndjson
 * npx doc-tools check-build-log build.ndjson --site-dir build/site/connect --min-pages 400 >> "$GITHUB_STEP_SUMMARY"
 *
 * # Block only on errors from these repositories; list the rest
 * npx doc-tools check-build-log build.ndjson --blocking-sources redpanda-data/rp-connect-docs,redpanda-data/connect
 */
programCli
  .command('check-build-log')
  .description('Check an Antora JSON build log: fail on error or fatal records or too few pages, print a Markdown summary')
  .argument('<log>', 'Antora log written with --log-format json (one JSON record per line)')
  .option('--site-dir <dir>', 'Output directory to count HTML pages in (with --min-pages)')
  .option('--min-pages <n>', 'Fail when fewer than <n> HTML pages were written under --site-dir')
  .option('--blocking-sources <repos>', 'Comma-separated owner/name repositories whose errors block (default: all). Errors with no source always block; others are listed only')
  .option('--format <format>', 'Output format: markdown or json', 'markdown')
  .option('--output <path>', 'Also write the output to this file')
  .action((log, options) => {
    const { runCli } = require('../tools/connect-docs/check-build-log')
    runCli(log, options)
  })

/**
 * recommendations-diff
 *
 * @description
 * Report which solution recommendations a pull request changes, with no site
 * build and no model. It reads the scoring inputs a published build wrote,
 * assets/data/doc-concepts.json (every eligible Product Docs page with its
 * concept IDs, every scored solution with its concepts, explicit related
 * docs, the relationships.yml decisions, and max_related and min_score),
 * from --origin (default https://docs.redpanda.com), and the taxonomy (the
 * checkout's, $REDPANDA_DOCS_PATH, or the origin's). Then it reads each
 * changed page at the merge base with --changed and at HEAD: a Product Docs
 * page's page-categories, or a solution overview's facets and categories (a
 * redpanda-solutions PR). Both sides are scored with the solutions-catalog
 * extension's own scoring (relationships.computeRelatedSolutions), so the
 * check and the build never disagree. A changed solution is scored against
 * every published page, because it moves the rarity of its concepts; a
 * changed doc page only against itself. Explicit related docs and editorial
 * relationships come from the published build. The report lists, per page,
 * each shown recommendation that appears, disappears (with the reason the
 * build gives for hiding it), or changes rank, with scores and the shared
 * concepts. It exits 0 whatever it finds, and when the published data cannot
 * be read it reports status unavailable with the reason and still exits 0.
 * Exit 2 only on a bad argument or a git failure.
 *
 * @why
 * Recommendations change when a page's categories or a solution's facets
 * change, and the effect is invisible until the site is built and someone
 * looks at the right page. This shows it on the PR, from data the build
 * already published.
 *
 * @example
 * # In a docs repository, on a PR branch
 * npx doc-tools recommendations-diff --changed origin/main
 *
 * # Against a deploy preview, writing the job summary and the JSON
 * npx doc-tools recommendations-diff --changed origin/main --origin https://deploy-preview-123--redpanda-docs-preview.netlify.app --summary "$GITHUB_STEP_SUMMARY" --output recommendations-diff.json
 */
programCli
  .command('recommendations-diff')
  .description('Report the solution recommendations a PR adds, removes, or reranks, scored from the published doc-concepts index')
  .requiredOption('--changed <base>', 'Compare HEAD with the merge base with <base>, for example origin/main')
  .option('--origin <url>', 'Site to read assets/data/doc-concepts.json and the taxonomy from (default: $DOC_TOOLS_RECOMMENDATIONS_ORIGIN, then https://docs.redpanda.com)')
  .option('--index <path|url>', 'doc-concepts.json to read instead of the origin\'s')
  .option('--taxonomy <path|url>', 'taxonomy.yml to use (default: the checkout, $REDPANDA_DOCS_PATH, then the origin\'s)')
  .option('--root <path>', 'Repository root (default: current directory)')
  .option('--format <format>', 'Output format: text or json', 'text')
  .option('--output <path>', 'Also write the JSON result to this file')
  .option('--summary <path>', 'Append a Markdown summary to this file, for example $GITHUB_STEP_SUMMARY')
  .action(async (options) => {
    const { runCli } = require('../tools/recommendations-diff')
    await runCli(options)
  })

/**
 * check-metadata
 *
 * @description
 * Check the taxonomy metadata in AsciiDoc page headers against the docs
 * taxonomy (taxonomy.yml in the docs repository). On every page,
 * `:page-categories:` values must resolve to a concept: an unknown value, a
 * deprecated value, or two values that are the same concept warn, and each
 * message names the replacement. On a solution overview
 * (`:page-layout: solution`), `:page-solution-use-cases:`,
 * `:page-solution-industries:`, `:page-solution-technologies:`, and
 * `:page-solution-platforms:` must resolve within their own facet, and an
 * unknown value or a duplicate concept is an error. `:page-topic-type:` is
 * checked against the content types, as a warning. --strict turns every
 * warning into an error. The taxonomy comes from --taxonomy (a path or URL),
 * else the docs checkout at the current directory, else $REDPANDA_DOCS_PATH,
 * else the published file. The build runs the same rules
 * (extension-utils/metadata-check.js), so the two never disagree.
 * --fix first rewrites `:page-categories:` in place: each value becomes its
 * concept's preferred label, a deprecated value becomes its replacements, and
 * a replacement that is a task is dropped (the task comes from the module).
 * Values that need a judgment call (no replacement, or a content type) are
 * left as they are and still warn.
 * --suggest also lists, for each page, the topics, use cases, technologies,
 * and industries its text names that its header does not carry yet, so
 * authors and agents choose values from the taxonomy instead of inventing
 * them. Matching is deterministic, with no model: every live concept's
 * prefLabel and altLabels are matched case-insensitively on whole words
 * against the title, `:description:`, the page path (module and directories),
 * section headings, and body, code included and included partials followed.
 * Words split on anything that is not a letter or digit, so the code literal
 * `postgres_cdc` names PostgreSQL (altLabel Postgres) and Change data capture
 * (altLabel CDC). A two-letter label such as Go matches only in its exact
 * case and never as the first word of a sentence. Hits are weighted title 8,
 * path 6, description 5, heading 1.5 each (up to 3), and body 1 + log2(n)
 * (at most 3). A suggestion never names a deprecated concept, never takes a
 * facet past its cardinality, and skips what the page carries or what that
 * implies; on a solution overview a technology that a topic implies (Iceberg
 * Topics implies Apache Iceberg) is suggested in page-solution-technologies.
 * Each suggestion has a score, a reason, and evidence (the matched term,
 * where, and the line). --min-score defaults to 5 for Product Docs pages and
 * 3 for solution overviews; --limit (per facet) to 3 and 6. Each suggestion
 * also has the line it belongs on (its attribute's entry in the header, else
 * the page's first line) and whether the page has no page-categories yet, and
 * the JSON lists the pages without page-categories under
 * `suggest.uncategorized`, with how many suggestions each got. Suggestions
 * are under `suggest` in the JSON, apart from `findings`, and never change
 * the exit code, with --strict or without. The reusable check-metadata
 * workflow reports them as notices and in the job summary.
 * Every changed file is also checked for glossterm targets with no glossary
 * entry (rule unknown-glossary-term, a warning): a target must be a term's
 * term-name or one of its alt-labels, ignoring case, unless the macro passes
 * an inline definition. In a build such a target renders as plain text with a
 * "not yet defined" tooltip. The glossary comes from --glossary (a term
 * partials directory, or a terms.json path or URL), else
 * shared/modules/terms/partials in the checkout or $REDPANDA_DOCS_PATH, else,
 * when the taxonomy also came from the site, the published terms.json.
 * --no-glossary skips this check.
 * --suggest also lists candidates: frequent, distinctive terms on a page that
 * no concept's label or altLabel matches, in any scheme, for proposing new
 * concepts or altLabels. They are repeated capitalized terms in prose (Amazon
 * S3, Debezium) and component identifiers (`aws_s3` output, xrefs to Connect
 * component pages), each with a count, the lines, and a likely facet from a
 * cue word after it (a connector, database, format, or product word). Terms
 * in the terminology lists (--terminology, default the docs glossary in the
 * checkout or $REDPANDA_DOCS_PATH) are dropped, and so are stop words and
 * common English, language keywords (NULL, GROUP BY), Kubernetes object kinds
 * (Pods, PersistentVolumeClaim), terms only ever on sales or licensing lines
 * (Redpanda Sales, Enterprise Edition), and words the page also writes in
 * lowercase. The product's own name is stripped from the front of a term
 * (Redpanda Terraform counts as Terraform) and alone is no term. Connect
 * component xrefs count for inputs, outputs, and caches only. --candidates-only skips the check and the suggestions and
 * aggregates candidates across the pages: one entry per term, with the pages
 * it is on, leaving out terms on more than a fifth of the pages
 * (boilerplate).
 * Exit 0 without errors, 1 with errors, 2 when the check could not run.
 *
 * @why
 * Categories, use cases, and technologies drive search facets and solution
 * recommendations, and a free-text value becomes a near-duplicate the moment
 * a second author writes one. This catches it on the PR, without a model, in
 * a form the docs agents and the PR review can read.
 *
 * @example
 * # Pages changed on this branch (what the docs PR check runs)
 * npx doc-tools check-metadata --changed origin/main
 *
 * # Specific pages or directories, JSON for a grader
 * npx doc-tools check-metadata modules/manage/pages/iceberg --format json
 *
 * # Against a local taxonomy, failing on warnings
 * npx doc-tools check-metadata --taxonomy ../docs/shared/modules/ROOT/attachments/taxonomy.yml --strict
 *
 * # Rewrite deprecated categories to their replacements, then check
 * npx doc-tools check-metadata --fix modules
 *
 * # Suggest taxonomy values for new pages, as JSON for an agent
 * npx doc-tools check-metadata --suggest --format json modules/manage/pages/new-page.adoc
 *
 * # Suggest only for changed pages that carry no categories, with a lower bar
 * npx doc-tools check-metadata --changed origin/main --suggest --suggest-empty-only --min-score 3
 *
 * # Terms across a repository that no concept covers, filtered by the style guide's word lists
 * npx doc-tools check-metadata --candidates-only --terminology shared/modules/terms/partials,../docs-team-standards/resources/writing-style/terminology.md --format json modules
 */
programCli
  .command('check-metadata')
  .description('Check page-categories and solution facet values in AsciiDoc page headers against the docs taxonomy')
  .argument('[paths...]', 'Files, directories, or globs to check, relative to --root (default: modules/**/*.adoc). With --changed, filters the changed files')
  .option('--changed <base>', 'Check only .adoc files changed between the merge base with <base> and HEAD, for example origin/main')
  .option('--taxonomy <path|url>', 'taxonomy.yml to use (default: the docs checkout, $REDPANDA_DOCS_PATH, then https://docs.redpanda.com/shared/_attachments/taxonomy.yml)')
  .option('--format <format>', 'Output format: text or json', 'text')
  .option('--strict', 'Treat warnings as errors')
  .option('--fix', 'Rewrite page-categories in place to current taxonomy labels, then check')
  .option('--root <path>', 'Repository root (default: current directory)')
  .option('--output <path>', 'Also write the JSON result to this file')
  .option('--suggest', 'Also suggest taxonomy values each page does not carry yet, matched from its title, description, path, headings, and body')
  .option('--min-score <n>', 'With --suggest, the lowest score to suggest (default: 5 on Product Docs pages, 3 on solution overviews)')
  .option('--limit <n>', 'With --suggest, the most suggestions per facet and page (default: 3 on Product Docs pages, 6 on solution overviews; never past the facet cardinality)')
  .option('--suggest-empty-only', 'With --suggest, suggest only for pages without :page-categories:')
  .option('--candidates-only', 'List only candidate terms, frequent distinctive terms that no concept matches, aggregated across the pages with the pages each appears in')
  .option('--glossary <path|url>', 'Glossary to check glossterm targets against: a term partials directory or a terms.json path or URL (default: shared/modules/terms/partials in the checkout or $REDPANDA_DOCS_PATH, then https://docs.redpanda.com/shared/_attachments/terms.json)')
  .option('--no-glossary', 'Do not check glossterm targets')
  .option('--terminology <paths>', 'With --suggest or --candidates-only, comma-separated terminology lists whose terms are never candidates: a glossary partials directory, a Markdown word list, or a text file (default: the docs glossary, shared/modules/terms/partials, in the checkout or $REDPANDA_DOCS_PATH)')
  .action(async (paths, options) => {
    const { runCli } = require('../tools/check-metadata')
    await runCli(paths, options)
  })

/**
 * check-reference-values
 *
 * @description
 * Check a docs checkout for reference values and references that the
 * propval:, rpkval:, connectval:, bloblval:, rpkcmd:, connect: and blobl:
 * macros could render from the published data, and for references to things the data does not have. Three kinds run
 * together, each selecting its dataset exactly as its macro does (from the
 * repo and any --lender checkouts), unless --data-file names one:
 * properties runs the migrate-property-values scan unchanged; rpk parses
 * every rpk invocation in shell blocks and backticked prose (unknown-command,
 * unknown-flag and deprecated-command, with "did you mean" suggestions) and
 * compares flag defaults stated in prose and in Default table columns with
 * the rpk data, and checks each hand-written xref to an rpk reference page as
 * the scanned component renders it (broken-link when the page does not
 * exist there, link-label-mismatch when the label names another command, and
 * exact when the label is the command in backticks and rpkcmd: would link the
 * same page); connect walks every pipeline config in YAML blocks and
 * examples files (unknown-component, unknown-field, deprecated components and
 * fields, and on a Cloud checkout cloud-unavailable-component for a
 * component Cloud does not offer), compares YAML comments that state a default ("# Optional
 * (default: ...)") and callouts and sentences that state one with the Connect
 * data, and checks each hand-written xref to a Connect component page, field
 * anchor or Bloblang page on every component that renders the file
 * (broken-link, link-label-mismatch, and exact when the label is just the
 * name and connect: or blobl: would link the same page and anchor). Statuses are propval's (exact, equivalent, mismatch, unset,
 * unverifiable, example output) plus reference. Plugin flags scraped from
 * --help never fail, and neither do findings in release notes, upgrade notes
 * or Connect migration guides. A `// value-check: ignore` comment line
 * suppresses findings on the next line or in the next block. Writes one JSON
 * and one Markdown report. --write applies only exact matches in the same
 * sentence (or a Connect callout) that name one target, never in a table,
 * block or YAML, and only when the line renders the same visible text before
 * and after through the real macros; an exact rpk xref, in prose or a table
 * cell, becomes rpkcmd:[...], and an exact Connect xref connect:[...] or
 * blobl:[...]. It also reports unlinked mentions: the first mention on a
 * page, as it renders with its includes, of an rpk command in inline code
 * (`rpk topic create`), a Connect component named with its type
 * (`kafka_franz` input, kafka_franz input) or, in Connect content, a
 * Bloblang call (`now()`, `.uppercase()`, `uppercase` method), when the page
 * links it nowhere and rpkcmd:, connect: or blobl: would link it. A mention
 * in a partial is reported at the partial when one page that includes it
 * shows it that way, and a partial no loaded page includes is judged on its
 * own. Never in blocks, headings, titles, table header rows, link
 * labels, nav files, release, upgrade or migration notes, generated pages
 * or the target's own page. They fail only at --fail-on links, and --write
 * turns them into links only with --write-links, keeping the text as
 * written. It also reports old names in macros and prose spans: an rpk
 * command written with an alias (`rpk cluster status` for rpk cluster info)
 * or a Connect component written with the name its page now aliases
 * (outputs/kafka_migrator) is an alias warning, and a deprecated rpk
 * command, Connect component or field, or Bloblang function or method is a
 * deprecated reference warning that names the replacement the data names.
 * Both fail only at --fail-on any or links. --write rewrites one to the
 * main or replacement name, keeping the rest of the call, when the data
 * names one replacement that has the same flag or field (and, for Connect,
 * is the same type), the line is not about the name, the main name is not
 * already written nearby, and the page does not use the old name elsewhere,
 * such as in an example; the line must then render as before except where
 * the name renders.
 * Exit 0 when no finding is at or above
 * --fail-on, 1 when one is, 2 when the check could not run (including
 * --write-links without --write).
 *
 * @why
 * Hand-typed defaults, flags and field names drift from the product with
 * every release, and nothing notices until a reader runs the command. The
 * value macros fix that for new prose; this finds the prose that needs them,
 * and the references that are already wrong, in a form CI can fail on.
 *
 * @example
 * # docs: rpk from the generator snapshot until the attachment is published
 * npx doc-tools check-reference-values --docs-dir . --data-file docs-data/rpk-v26.2.2.json --lender ../rp-connect-docs --report-dir ./reference-values
 *
 * # cloud-docs borrows property and rpk data from docs, Connect data from rp-connect-docs
 * npx doc-tools check-reference-values --docs-dir ../cloud-docs --lender ../docs ../rp-connect-docs --data-file ../docs/docs-data/rpk-v26.2.2.json
 *
 * # Only the files a pull request changed, with GitHub annotations
 * npx doc-tools check-reference-values --files $(git diff --name-only origin/main -- '*.adoc') --annotations github
 *
 * # Apply the auto-safe exact matches, then fail on anything left
 * npx doc-tools check-reference-values --write --fail-on mismatch
 *
 * # Also link the first unlinked mention of each command, component and call
 * npx doc-tools check-reference-values --write --write-links --data-file docs-data/rpk-v26.2.2.json --lender ../rp-connect-docs
 *
 * @requirements
 * - An Antora component checkout (antora.yml and modules/)
 * - The data: redpanda-properties-<tag>.json and rpk-<version>.json attachments
 *   in a reference module, connect-<version>.json in rp-connect-docs, or --data-file
 */
programCli
  .command('check-reference-values')
  .description('Check prose, shell blocks and YAML against the property, rpk and Connect data: report hand-written values the value macros could render, and unknown or deprecated commands, flags, components and fields')
  .option('--docs-dir <path>', 'Root of the repo being scanned (antora.yml and modules/)', '.')
  .option('--lender <path...>', 'Other component checkouts read into the same catalog, so data is selected exactly as the macros select it (for example ../docs ../rp-connect-docs)')
  .option('--kinds <list>', 'Comma-separated kinds to run: properties, rpk, connect, operator (default: all; a named kind with no data is a setup error)')
  .option('--data-file <path...>', 'Dataset files that bypass selection, recognized by name: redpanda-properties-v<tag>.json, rpk-v<version>.json (the docs-data snapshot works), connect-<version>.json, operator-flags-v<version>.json')
  .option('--files <path...>', 'Scan only these files, relative to --docs-dir')
  .option('--diff <base>', 'Fail only on findings on lines added or changed since <base> (git diff <base>...HEAD); findings on other lines are reported but do not fail')
  .option('--report-dir <path>', 'Where to write reference-values-report.json and reference-values-report.md', '.')
  .option('--write', 'Apply auto-safe exact replacements with the value macros, and rewrite writable aliases and deprecated names to the main or replacement name')
  .option('--write-links', 'With --write, also turn unlinked mentions into rpkcmd:, connect: and blobl: links, keeping the text as written')
  .option('--fail-on <level>', 'none, mismatch (mismatches, reference errors, stale rpk and Connect examples), any (also exact, equivalent, unset, reference warnings such as deprecated names, and aliases) or links (also unlinked mentions)', 'mismatch')
  .option('--annotations <format>', 'Also print GitHub workflow annotations: github')
  .action((options) => {
    const { runCli } = require('../tools/reference-values')
    process.exitCode = runCli(options)
  })

/**
 * check-rendered-html
 *
 * @description
 * Scan the rendered HTML of one or more Antora component paths for AsciiDoc
 * that did not convert: literal backticks outside code, literal `xref:` or
 * `include::` text, leftover {page-*} or {env-*} attribute references, `|===`
 * table markup, Asciidoctor's "Unresolved include directive" text, links with
 * the `unresolved` class, and empty sections (a heading followed directly by a
 * heading of the same or higher level). Also checks links: a fragment with no
 * matching id on its target page (broken-anchor), and a relative or
 * root-relative link under a link root that is not in the build
 * (broken-link). External links are ignored; links outside every link root,
 * or into a root the build does not contain, are counted as unchecked. Only
 * the page body is scanned. Reports findings per page and exits 0 unless
 * --strict.
 *
 * With --changed-pages, findings are split into those on the listed pages and
 * the rest, and --strict exits 1 only when a listed page has findings, so
 * defects already on the base never fail a PR.
 *
 * @why
 * These defects reach readers without a single line in the Antora log: two
 * backticks for an empty enum option, or a backtick glued to the next word,
 * render as literal backticks on the published page.
 *
 * @example
 * npx doc-tools check-rendered-html build/site --component connect >> "$GITHUB_STEP_SUMMARY"
 *
 * # Fail on any finding
 * npx doc-tools check-rendered-html build/site --strict
 *
 * # Self-managed and Cloud Connect pages; fail only on the pages a PR changed
 * npx doc-tools check-rendered-html build/site --component connect,cloud-data-platform/develop/connect \
 *   --changed-pages changed-pages.txt --strict
 */
programCli
  .command('check-rendered-html')
  .description('Scan rendered Antora HTML for unconverted AsciiDoc (literal backticks, xref:, include::, attributes, tables, empty sections) and broken anchors and links')
  .argument('<site-dir>', 'Antora output directory (the --to-dir of the build)')
  .option('--component <path>', 'Component output path to scan under <site-dir>; repeat it or give a comma list, for example connect,cloud-data-platform/develop/connect (default: connect)', (value, previous = []) => previous.concat(value))
  .option('--link-root <path>', 'Site path whose linked pages must exist; repeat it or give a comma list. Scanned components are always included. Links outside every root, or into a root not in the build, are counted as unchecked (default: connect,cloud-data-platform/develop/connect)', (value, previous = []) => previous.concat(value))
  .option('--pages <file>', 'Only scan the pages listed in <file>, one path relative to <site-dir> per line')
  .option('--changed-pages <file>', 'Pages a PR changed: one path relative to <site-dir> per line (the sitePath from connect-docs-diff) or connect-docs-diff --format json output. All pages are still scanned; findings are split into changed and other pages, and --strict fails only on changed pages')
  .option('--format <format>', 'Output format: markdown or json', 'markdown')
  .option('--output <path>', 'Also write the output to this file')
  .option('--strict', 'Exit 1 when any finding exists, or with --changed-pages when a changed page has findings (default: always exit 0)')
  .action((siteDir, options) => {
    const { runCli } = require('../tools/connect-docs/check-rendered-html')
    runCli(siteDir, options)
  })

/**
 * connect-docs-diff
 *
 * @description
 * Compare two trees written by connect's docs generator, for example a PR's
 * merge base and its head, and map each added, removed, or changed partial or
 * example to the docs.redpanda.com page that includes it. Prints a Markdown
 * table of changed pages with links, then a unified diff per file in
 * collapsible blocks, capped in size. A tree root can be connect's docs/
 * directory, its modules/ directory, or the components/ directory.
 *
 * @why
 * Writers review Go string literals today and never see the page. The
 * generated output is the published change: connect strings, benthos strings
 * from a go.mod bump, and generator changes all show up here.
 *
 * @example
 * npx doc-tools connect-docs-diff base/modules head/modules >> "$GITHUB_STEP_SUMMARY"
 * npx doc-tools connect-docs-diff base/modules head/modules --format json
 */
programCli
  .command('connect-docs-diff')
  .description('Diff two generated Connect docs trees and map each changed partial or example to its published page')
  .argument('<base-dir>', 'Generated tree of the base (merge base) commit')
  .argument('<head-dir>', 'Generated tree of the head commit')
  .option('--format <format>', 'Output format: markdown or json', 'markdown')
  .option('--site-url <url>', 'Docs site the page links point at', 'https://docs.redpanda.com')
  .option('--max-bytes <n>', 'Cap on the Markdown output size; diffs past it are counted, not shown', '60000')
  .option('--output <path>', 'Also write the output to this file')
  .action((baseDir, headDir, options) => {
    const { runCli } = require('../tools/connect-docs/diff-generated')
    runCli(baseDir, headDir, options)
  })

/**
 * preview-string
 *
 * @description
 * Render ONE doc-string declaration from local engineering source to the
 * final published snippet: properties through the real extractor +
 * Handlebars template (two panes when --overrides shows a docs-repo
 * override masking the source string), rpk through the real
 * formatDescription() transformer, and metrics/helm/crd/connect in their
 * published output shapes.
 *
 * @why
 * Engineers can see what their embedded string becomes on
 * docs.redpanda.com BEFORE it ships - including whether an override in the
 * docs repo would silently mask their fix.
 *
 * @example
 * # What does this property's docs section look like?
 * npx doc-tools preview-string --repo ~/redpanda --surface properties --name log_segment_size
 *
 * # Is my override masking the source string?
 * npx doc-tools preview-string --repo ~/redpanda --surface properties --name log_segment_size --overrides ~/docs/docs-data/property-overrides.json
 *
 * # What does formatDescription do to my rpk Long text?
 * npx doc-tools preview-string --repo ~/redpanda --surface rpk --name health
 */
programCli
  .command('preview-string')
  .description('Render one embedded doc string (property, rpk command/flag, metric, helm key, CRD field, connect field) as it will publish')
  .requiredOption('--repo <path>', 'Path to an existing engineering checkout. Nothing is cloned.')
  .requiredOption('--surface <surface>', 'One of: properties, rpk, metrics, helm, crd, connect')
  .requiredOption('--name <name>', 'Declaration name: property name, rpk command token or --flag, metric name, helm key path, CRD json field (or Struct.field), connect component/field name')
  .option('--overrides <path>', 'Docs-repo overrides JSON (properties only): adds an "as shipped" pane and a MASKED-BY-OVERRIDE notice when the override differs')
  .action((options) => {
    const { runCli } = require('../tools/preview-string')
    runCli(options)
  })

// ====================================================================
// OVERRIDES COMMANDS
// ====================================================================
const overridesGroup = new Command('overrides').description('Audit docs-side override files against extracted source strings')

/**
 * @description Field-level classification of override entries against the
 * strings extracted from engineering source. Each override field classifies
 * as REDUNDANT (source already matches; retire it), UPSTREAMABLE (send the
 * prose upstream), KEEP_UNTIL_UPSTREAMED (markup-laden SPLIT case with a
 * stripped upstream candidate), UPSTREAMABLE_SLOT (migrate to a source
 * metadata slot), REDUNDANT_OR_UPSTREAMABLE (needs a human ruling), KEEP
 * (docs enrichment by design), or REVIEW (possible source bug; never
 * auto-delete). See tools/overrides-audit/README.adoc for the full rules
 * and the upstream_ref policy.
 *
 * @why Description overrides are stopgaps awaiting an upstream source fix;
 * once the fixed string ships in a release they silently mask all future
 * source improvements. This audit powers the retirement loop (delete
 * REDUNDANT fields on each release regeneration) and the upstreaming loop
 * (draft source PRs from the UPSTREAMABLE/SPLIT candidates).
 *
 * @example
 * # Audit the docs repo property overrides against a raw extraction
 * npx doc-tools overrides audit \
 *   --overrides docs-data/property-overrides.json \
 *   --extracted tools/property-extractor/gen/properties-output.json \
 *   --format human
 *
 * # Audit the docs repo rpk overrides against the newest committed snapshot
 * npx doc-tools overrides audit --surface rpk \
 *   --overrides docs-data/rpk-overrides.json \
 *   --extracted docs-data/rpk-v26.2.2.json \
 *   --format human
 *
 * # Audit rpk overrides against rpk built from source, with source locations
 * npx doc-tools overrides audit --surface rpk \
 *   --overrides docs-data/rpk-overrides.json \
 *   --repo ../streaming-enterprise/src/go/rpk
 *
 * # Audit metric overrides against the help strings in a Redpanda checkout
 * npx doc-tools overrides audit --surface metrics \
 *   --overrides docs-data/metric-overrides.json \
 *   --repo ../streaming-enterprise
 *
 * @requirements
 * For properties, the --extracted file must be the property extractor's RAW
 * output (its --output file, without overrides applied). The enhanced output
 * and the versioned redpanda-properties-<tag>.json attachments already have
 * overrides applied, so auditing against them classifies everything
 * REDUNDANT. For rpk, --extracted is the newest docs-data/rpk-v<version>.json
 * snapshot: the audit reads its raw_tree (what the binary printed) and
 * refuses a file that only carries the override-merged tree. For rpk,
 * --repo needs Go and a streaming-enterprise src/go/rpk checkout. For
 * metrics, --extracted is the output of tools/metrics/extract_source.py, and
 * --repo needs python3 and git: the extractor reads the checkout at HEAD, or
 * at --ref, and never the working tree.
 */
overridesGroup
  .command('audit')
  .description('Classify each override field as redundant, upstreamable, or keep against extracted source strings')
  .requiredOption('--overrides <path>', 'Path to the overrides JSON file (for example docs-data/property-overrides.json)')
  .option('--extracted <path>', 'Path to the extracted source JSON: the property extractor raw output (properties surface), the newest docs-data/rpk-v<version>.json snapshot (rpk surface, compared against its raw_tree), or the output of tools/metrics/extract_source.py (metrics surface)')
  .addOption(new Option('--surface <surface>', 'Override surface to audit').choices(['properties', 'rpk', 'metrics']).default('properties'))
  .addOption(new Option('--format <format>', 'Output format').choices(['json', 'human']).default('json'))
  .option('--repo <path>', 'Alternative to --extracted. Properties: a redpanda checkout to extract raw source strings from. rpk: a streaming-enterprise src/go/rpk directory; without --extracted, the audit builds rpk there and reads its --print-tree output, and unless --locations is given it also locates each string so UPSTREAMABLE rows carry source_file/source_line. Run it on Linux, where the docs snapshot comes from. Metrics: a streaming-enterprise checkout; the audit lists the metric families it registers at HEAD, or at --ref')
  .option('--ref <ref>', 'metrics only: the git ref --repo is read at, instead of HEAD')
  .option('--locations <path>', 'rpk only: output of the locate-strings analyzer (tools/rpk-docs/scripts/locate-strings) to take source_file/source_line from, instead of running it through --repo')
  .option('--output <path>', 'Also write the JSON result to this file')
  .action((options) => {
    const { runAudit, formatHumanReport } = require('../tools/overrides-audit')
    try {
      const result = runAudit(options)
      if (options.output) {
        fs.mkdirSync(path.dirname(path.resolve(options.output)), { recursive: true })
        fs.writeFileSync(path.resolve(options.output), JSON.stringify(result, null, 2) + '\n')
        console.error(`JSON result written to ${options.output}`)
      }
      console.log(options.format === 'human' ? formatHumanReport(result) : JSON.stringify(result, null, 2))
    } catch (err) {
      fail(err.message)
    }
  })

/**
 * @description Build the plain-text prompt an external LLM triage call
 * should send for one UPSTREAMABLE or SPLIT KEEP_UNTIL_UPSTREAMED audit row.
 * Reads a single candidate object (not an array) from --candidate. See
 * tools/overrides-audit/triage.js for the prompt contract.
 *
 * @why Separated from the actual LLM call so the workflow that runs it can
 * use whatever action/model it wants; this command only builds the prompt.
 *
 * @example
 * npx doc-tools overrides triage-prompt --candidate candidate.json
 */
overridesGroup
  .command('triage-prompt')
  .description('Build the triage prompt for one UPSTREAMABLE/SPLIT candidate')
  .requiredOption('--candidate <path>', 'Path to a single candidate row JSON file (one object, not an array)')
  .action((options) => {
    const { buildTriagePrompt } = require('../tools/overrides-audit/triage')
    try {
      const candidate = JSON.parse(fs.readFileSync(path.resolve(options.candidate), 'utf8'))
      console.log(buildTriagePrompt(candidate))
    } catch (err) {
      fail(err.message)
    }
  })

/**
 * @description Parse the raw text an LLM triage call returned for one
 * candidate and merge it into that candidate's manifest row, adding
 * agent_verdict / agent_reason / triage_failed. Any malformed, empty, or
 * unexpected response degrades to a safe AMBIGUOUS verdict rather than
 * throwing — a triage call failing is not a reason to fail the pipeline,
 * it's a reason to ask a human. See tools/overrides-audit/triage.js.
 *
 * @example
 * npx doc-tools overrides triage-parse --candidate candidate.json --response response.txt
 */
overridesGroup
  .command('triage-parse')
  .description('Merge an LLM triage response into a candidate row')
  .requiredOption('--candidate <path>', 'Path to the candidate row JSON file this response answers')
  .requiredOption('--response <path>', 'Path to the raw text file the LLM triage call returned')
  .action((options) => {
    const { triageCandidate } = require('../tools/overrides-audit/triage')
    try {
      const candidate = JSON.parse(fs.readFileSync(path.resolve(options.candidate), 'utf8'))
      // A triage call that failed before writing its output leaves no
      // response file. Treat that as an empty response so it reaches the
      // AMBIGUOUS fallback instead of failing the command.
      let rawResponse = ''
      try {
        rawResponse = fs.readFileSync(path.resolve(options.response), 'utf8')
      } catch (err) {
        if (err.code !== 'ENOENT') throw err
      }
      console.log(JSON.stringify(triageCandidate(candidate, rawResponse), null, 2))
    } catch (err) {
      fail(err.message)
    }
  })

/**
 * @description Render one plain-English markdown report section from a
 * batch of triaged candidate rows (rows already carrying agent_verdict from
 * triage-parse). See tools/overrides-audit/report.js for what each section
 * contains and what happens to rows outside the requested verdict.
 *
 * @example
 * npx doc-tools overrides report --candidates triaged.json --section upstream
 */
overridesGroup
  .command('report')
  .description('Build a plain-English markdown report section from triaged candidates')
  .requiredOption('--candidates <path>', 'Path to a JSON array of triaged candidate rows')
  .addOption(new Option('--section <section>', 'Which report section to build').choices(['upstream', 'retirement', 'ambiguous', 'unlocatable']).makeOptionMandatory())
  .addOption(new Option('--surface <surface>', 'The surface the candidates came from, for the wording of the section. Needed only for a section with no candidates, because rows from the metrics surface carry it').choices(['properties', 'rpk', 'metrics']))
  .action((options) => {
    const { buildUpstreamSection, buildRetirementSection, buildAmbiguousDigest, buildUnlocatableSection } = require('../tools/overrides-audit/report')
    const BUILDERS = { upstream: buildUpstreamSection, retirement: buildRetirementSection, ambiguous: buildAmbiguousDigest, unlocatable: buildUnlocatableSection }
    try {
      const candidates = JSON.parse(fs.readFileSync(path.resolve(options.candidates), 'utf8'))
      console.log(BUILDERS[options.section](candidates, { surface: options.surface }))
    } catch (err) {
      fail(err.message)
    }
  })

programCli.addCommand(automation)
/**
 * validate kapa-source-groups
 *
 * @description
 * Checks that every streaming docs version currently published has a Kapa source, so Ask AI
 * can scope answers to it. Exit status is meaningful: 0 every version is covered, 1 a version
 * is missing, 2 the command itself failed (Kapa or the sitemap unreachable, bad credentials).
 *
 * A version counts as covered when Kapa has a source named `Documentation (X)` for it, that
 * source is assigned to a source group, AND the committed mapping (docs-data/kapa-source-groups.json)
 * has a segment for it whose group_id is a group that source actually sits in. Four gaps are
 * reported, each with its own line:
 *
 * - missing: the version is published but Kapa has no `Documentation (X)` source.
 * - unassigned: the source exists but is in no group, so it is global in Kapa and returned for
 *   EVERY query on every version.
 * - unmapped: Kapa has the grouped source but the committed mapping has no segment for it. Every
 *   deployed surface reads the mapping, not Kapa, so readers on that version silently get the
 *   default segment until the mapping is regenerated and released.
 * - mismatched: the mapping has the segment but its group_id is not a group the version's source
 *   sits in, which is what a group deleted and recreated in the dashboard, or a source moved into
 *   another version's group, looks like. Every Ask AI query on that version is then scoped to a
 *   group that no longer holds its docs, until the mapping is regenerated and released.
 *
 * The prerelease segment (/streaming/beta/) is ignored: a beta publishes there for the whole
 * pre-GA cycle and is not expected to have a Kapa group of its own.
 *
 * @why
 * The latest release always publishes at /streaming/current/, and the `Documentation (current)`
 * crawl follows it, so latest is never the version that goes missing. The one that goes missing
 * is the version that just got archived: when 26.3 ships, 26.2 moves to /streaming/26.2/ and
 * needs a crawl of its own that nobody has made yet. Kapa has no write API, so that crawl is
 * created by hand in the dashboard, and nothing else notices when it is forgotten. Readers on the
 * archived version then silently fall back to the default segment.
 *
 * Run it on a schedule so the gap opens an issue rather than waiting for a bug report.
 *
 * @example
 * export KAPA_API_KEY=... KAPA_PROJECT_ID=...
 * npx doc-tools validate kapa-source-groups
 *
 * # Check a preview or staging site instead of production
 * npx doc-tools validate kapa-source-groups --site-url https://deploy-preview-123--redpanda-documentation.netlify.app
 *
 * @requirements
 * - Kapa API key and project ID, set via KAPA_API_KEY and KAPA_PROJECT_ID
 * - Internet connection to reach https://api.kapa.ai and the docs site's sitemap
 */
validation
  .command('kapa-source-groups')
  .description('Check every published streaming version has a grouped Kapa source and the committed mapping points at that group (exit 0 in sync, 1 gap, 2 error)')
  .option('--site-url <url>', 'Docs site whose sitemap says which versions are published', 'https://docs.redpanda.com')
  .option('--mapping <file>', 'Committed mapping every surface reads', 'docs-data/kapa-source-groups.json')
  .action(async (options) => {
    const { fetchKapaSourceVersions } = require('../tools/kapa-source-groups/kapa-source-versions.js')
    const { fetchPublishedSegments, isPrereleaseSegment } = require('../tools/kapa-source-groups/published-segments.js')
    const { requireKapaCredentials } = require('../cli-utils/kapa-credentials')

    // Printed only where a gap has actually been established, and required by
    // kapa-source-groups-drift.sh before it files an issue. Exit 1 alone is not
    // trustworthy: Commander exits 1 on a usage error and an uncaught throw
    // exits 1 too, so without this a typo'd flag would file an issue quoting a
    // stack trace as the report.
    const SENTINEL = 'KAPA_DRIFT_CONFIRMED'

    // Exit 2 is reserved for "could not find out", so the scheduled job can tell
    // "a version is missing" apart from "Kapa was down" and not file a false issue.
    let published, kapa
    try {
      const { apiKey, projectId } = requireKapaCredentials()
      ;[published, kapa] = await Promise.all([
        fetchPublishedSegments({ siteUrl: options.siteUrl }),
        fetchKapaSourceVersions({ apiKey, projectId }),
      ])
    } catch (err) {
      console.error(`Error: Could not check Kapa sources: ${err.message}`)
      process.exit(2)
    }

    // The committed mapping is what every surface actually reads (the Antora
    // extension, docs-ui, the /api/ proxy, the MCP server). Kapa having a
    // grouped source is necessary but not sufficient: if nobody regenerated and
    // released the mapping, readers on that version still get the default
    // segment and nothing else would ever say so.
    let mappedSegments, mappedGroupIds
    try {
      const mappingPath = path.resolve(options.mapping)
      const mapping = JSON.parse(fs.readFileSync(mappingPath, 'utf8'))
      if (!mapping || typeof mapping.segments !== 'object' || mapping.segments === null) {
        throw new Error('no segments object')
      }
      mappedSegments = new Set(Object.keys(mapping.segments))
      mappedGroupIds = new Map(Object.entries(mapping.segments)
        .map(([seg, entry]) => [seg, entry && entry.group_id != null ? String(entry.group_id) : null]))
    } catch (err) {
      console.error(`Error: Could not read the committed mapping at ${options.mapping}: ${err.message}`)
      process.exit(2)
    }

    // A beta publishes at /streaming/beta/ for the whole pre-GA cycle and has no
    // group of its own by design. Reporting it would file a false issue weekly.
    const prerelease = published.filter(isPrereleaseSegment)
    const versions = published.filter((v) => !isPrereleaseSegment(v))

    const missing = versions.filter((v) => !kapa.covered.has(v) && !kapa.unassigned.has(v))
    const unassigned = versions.filter((v) => kapa.unassigned.has(v))
    const unmapped = versions.filter((v) => kapa.covered.has(v) && !mappedSegments.has(v))
    // The mapping is what gets sent with every query, so its group_id has to be a
    // group the version's source is in right now. A group deleted and recreated
    // keeps its name and gets a new id; a source moved to another version's
    // group leaves the old id pointing at a group without these docs. Kapa
    // reports neither, and the three checks above pass in both cases.
    const mismatched = versions.filter((v) => {
      if (!kapa.covered.has(v) || !mappedSegments.has(v)) return false
      const want = mappedGroupIds.get(v)
      const have = kapa.groups.get(v) || new Set()
      return !want || !have.has(want)
    })

    if (prerelease.length) {
      console.log(`  (ignoring prerelease segment${prerelease.length > 1 ? 's' : ''} ${prerelease.join(', ')}, ` +
        'which publishes for the pre-GA cycle and is not expected to have a Kapa group)')
    }

    if (missing.length === 0 && unassigned.length === 0 && unmapped.length === 0 && mismatched.length === 0) {
      console.log(`✓ Every published streaming version (${versions.join(', ')}) has a Kapa source in a group, ` +
        `and ${options.mapping} points each one at that group.`)
      process.exit(0)
    }

    console.log('✗ Kapa and the committed mapping are out of sync for published streaming docs versions.\n')
    for (const v of missing) {
      console.log(`  - ${v}: published at /streaming/${v}/ but Kapa has no "Documentation (${v})" source. ` +
        'Readers on this version fall back to the default segment.')
    }
    for (const v of unassigned) {
      console.log(`  - ${v}: "Documentation (${v})" exists but is not in a source group, so it is global ` +
        'and returned for every query on every version.')
    }
    for (const v of unmapped) {
      console.log(`  - ${v}: Kapa has a grouped "Documentation (${v})" source, but ${options.mapping} has no ` +
        `"${v}" segment. Readers on this version fall back to the default segment until the mapping is ` +
        'regenerated and released.')
    }
    for (const v of mismatched) {
      const want = mappedGroupIds.get(v)
      const have = [...(kapa.groups.get(v) || [])]
      console.log(`  - ${v}: ${options.mapping} scopes this version to group ${want || '(no group_id)'}, but Kapa has ` +
        `"Documentation (${v})" in ${have.length === 1 ? 'group' : 'groups'} ${have.join(', ')}. Every Ask AI query on ` +
        'this version is sent with a group that no longer holds its docs until the mapping is regenerated and released.')
    }
    if (missing.length || unassigned.length) {
      console.log('\nIn the Kapa dashboard: Sources > Add source for the crawl, then assign it to the version ' +
        'group under Sources > Manage groups. Then regenerate the mapping:\n  doc-tools generate kapa-source-groups')
    } else {
      console.log('\nRegenerate the mapping and release docs-extensions-and-macros:\n  doc-tools generate kapa-source-groups')
    }
    console.log(`\n${SENTINEL}`)
    process.exit(1)
  })

programCli.addCommand(validation)
programCli.addCommand(overridesGroup)
programCli.parse(process.argv)
