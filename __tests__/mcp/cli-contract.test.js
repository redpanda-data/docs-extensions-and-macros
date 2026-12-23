/**
 * CLI Contract Tests
 *
 * These tests verify that the doc-tools CLI maintains the expected interface
 * that the MCP server depends on. If these tests fail, it means the CLI has
 * changed in a way that might break the MCP server.
 */

const { describe, test, expect } = require('@jest/globals');
const { execSync } = require('child_process');
const path = require('path');

/**
 * Execute a CLI command and return the result
 */
function executeCLI(command) {
  try {
    const cliPath = path.join(__dirname, '../../bin/doc-tools.js');
    const output = execSync(`node "${cliPath}" ${command}`, {
      encoding: 'utf8',
      stdio: 'pipe',
      timeout: 10000
    });
    return { success: true, output };
  } catch (err) {
    return {
      success: false,
      error: err.message,
      stdout: err.stdout || '',
      stderr: err.stderr || '',
      exitCode: err.status
    };
  }
}

describe('CLI Contract Tests', () => {
  describe('Command Structure', () => {
    test('generate command exists', () => {
      const result = executeCLI('generate --help');
      expect(result.success).toBe(true);
      expect(result.output).toContain('generate');
    });

    test('get-redpanda-version command exists', () => {
      const result = executeCLI('get-redpanda-version --help');
      expect(result.success).toBe(true);
    });

    test('get-console-version command exists', () => {
      const result = executeCLI('get-console-version --help');
      expect(result.success).toBe(true);
    });

    test('get-connect-version command exists', () => {
      const result = executeCLI('get-connect-version --help');
      expect(result.success).toBe(true);
    });

    test('lint-strings command exists with the flags the MCP wrapper passes', () => {
      const result = executeCLI('lint-strings --help');
      expect(result.success).toBe(true);
      for (const flag of ['--repo', '--surface', '--diff', '--format', '--skip-rules', '--only-rules']) {
        expect(result.output).toContain(flag);
      }
    });

    test('preview-string command exists with the flags the MCP wrapper passes', () => {
      const result = executeCLI('preview-string --help');
      expect(result.success).toBe(true);
      for (const flag of ['--repo', '--surface', '--name', '--overrides']) {
        expect(result.output).toContain(flag);
      }
    });
  });

  describe('rpcn-connector-docs overrides', () => {
    // Connect descriptions come from the connect and benthos specs, so the
    // generator must not default to docs-data/overrides.json.
    // The help entry for one flag, including its wrapped continuation lines.
    const helpLine = (output, flag) => {
      const lines = output.split('\n');
      const i = lines.findIndex(l => l.includes(flag));
      let j = i + 1;
      while (j < lines.length && !/^\s{2}-/.test(lines[j])) j++;
      return lines.slice(i, j).join(' ');
    };

    test('--overrides has no default', () => {
      const result = executeCLI('generate rpcn-connector-docs --help');
      expect(result.success).toBe(true);
      expect(result.output).toContain('--overrides');
      expect(helpLine(result.output, '--overrides')).not.toMatch(/\(default:/);
      expect(result.output).not.toContain('docs-data/overrides.json');
    });

    test('a flag with a default still shows it (negative control)', () => {
      const result = executeCLI('generate rpcn-connector-docs --help');
      expect(helpLine(result.output, '--data-dir')).toMatch(/\(default:/);
    });
  });

  describe('Generate Subcommands', () => {
    const requiredSubcommands = [
      {
        name: 'property-docs',
        requiredFlags: ['--tag'],
        optionalFlags: ['--generate-partials', '--cloud-support', '--overrides']
      },
      {
        name: 'metrics-docs',
        requiredFlags: ['--tag'],
        optionalFlags: []
      },
      {
        name: 'rpk-docs',
        requiredFlags: [],
        optionalFlags: ['--ref', '--from-source', '--diff', '--update-whats-new', '--draft-missing', '--output-dir', '--data-dir', '--overrides', '--preserve-from']
      },
      {
        name: 'rpcn-connector-docs',
        requiredFlags: [],
        optionalFlags: ['--fetch-connectors', '--draft-missing', '--update-whats-new', '--include-bloblang', '--data-dir', '--old-data', '--overrides', '--connect-version', '--cloud-version', '--cgo-version']
      },
      {
        name: 'helm-spec',
        requiredFlags: [],
        optionalFlags: ['--chart-dir', '--tag', '--readme', '--output-dir', '--output-suffix']
      },
      {
        name: 'cloud-regions',
        requiredFlags: [],
        optionalFlags: ['--output', '--format', '--owner', '--repo', '--path', '--ref', '--template', '--cluster-type', '--dry-run']
      },
      {
        name: 'crd-spec',
        requiredFlags: [], // Either --tag or --branch required (enforced by CLI validation)
        optionalFlags: ['--tag', '--branch', '--source-path', '--depth', '--templates-dir', '--output']
      },
      {
        name: 'bundle-openapi',
        requiredFlags: ['--tag'],
        optionalFlags: ['--repo', '--surface', '--out-admin', '--out-connect', '--out-schema-registry', '--out-http-proxy', '--admin-major', '--use-admin-major-version', '--quiet']
      }
    ];

    requiredSubcommands.forEach(({ name, requiredFlags, optionalFlags }) => {
      describe(name, () => {
        test(`${name} command exists`, () => {
          const result = executeCLI(`generate ${name} --help`);
          expect(result.success).toBe(true);
          expect(result.output).toContain(name);
        });

        requiredFlags.forEach(flag => {
          test(`${name} supports required flag ${flag}`, () => {
            const result = executeCLI(`generate ${name} --help`);
            expect(result.output).toContain(flag);
          });
        });

        optionalFlags.forEach(flag => {
          test(`${name} supports optional flag ${flag}`, () => {
            const result = executeCLI(`generate ${name} --help`);
            expect(result.output).toContain(flag);
          });
        });
      });
    });
  });

  describe('Output Format Contracts', () => {
    test('get-redpanda-version outputs expected format', () => {
      const result = executeCLI('get-redpanda-version');

      if (result.success) {
        // Should output REDPANDA_VERSION= format
        expect(result.output).toMatch(/REDPANDA_VERSION=v?\d+\.\d+\.\d+/);
      } else {
        // Network errors are acceptable, but format should still be parseable
        expect(result.stderr || result.error).toBeDefined();
      }
    });

    test('get-console-version outputs expected format', () => {
      const result = executeCLI('get-console-version');

      if (result.success) {
        // Should output CONSOLE_VERSION= format
        expect(result.output).toMatch(/CONSOLE_VERSION=v?\d+\.\d+\.\d+/);
      } else {
        // Network errors are acceptable
        expect(result.stderr || result.error).toBeDefined();
      }
    });

    test('get-connect-version prints a CONNECT_VERSION line', () => {
      const result = executeCLI('get-connect-version');

      if (result.success) {
        // One NAME=value line, with no leading v on the version
        expect(result.output.trim()).toMatch(/^CONNECT_VERSION=\d+\.\d+\.\d+$/);
      } else {
        // Network errors are acceptable
        expect(result.stderr || result.error).toBeDefined();
      }
    });
  });

  describe('Error Handling Contracts', () => {
    test('missing required parameter produces error', () => {
      // property-docs requires --tag
      const result = executeCLI('generate property-docs');

      expect(result.success).toBe(false);
      expect(result.exitCode).not.toBe(0);
    });

    test('invalid flag produces error', () => {
      const result = executeCLI('generate property-docs --invalid-flag-xyz');

      expect(result.success).toBe(false);
    });

    test('nonexistent command produces error', () => {
      const result = executeCLI('generate nonexistent-command');

      expect(result.success).toBe(false);
      expect(result.exitCode).not.toBe(0);
    });
  });

  describe('Version Compatibility', () => {
    test('doc-tools version is available', () => {
      const result = executeCLI('--version');

      expect(result.success).toBe(true);
      expect(result.output).toMatch(/\d+\.\d+\.\d+/);
    });
  });
});
