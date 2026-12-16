'use strict'

const fs = require('fs')
const path = require('path')
const YAML = require('yaml')

const { execRun } = require('./helpers/exec-run')

/**
 * The claude-skill action serves two kinds of caller:
 *
 *   - PR review (docs-pr-review-reusable.yml), which passes pr_number and
 *     needs the PR head checked out and the base branch's CLAUDE.md loaded,
 *   - headless curation (docs update-release-notes.yml), which has no PR,
 *     downloads its inputs into the workspace first, and needs both of those
 *     steps skipped. A checkout into the workspace root deletes those inputs.
 *
 * These tests pin that split, and check that pr_number cannot carry anything
 * but digits into the git ref and API path it is used in.
 */

const REPO_ROOT = path.join(__dirname, '..', '..')
const ACTION_PATH = path.join(REPO_ROOT, '.github', 'actions', 'claude-skill', 'action.yml')
const action = YAML.parse(fs.readFileSync(ACTION_PATH, 'utf8'))
const steps = action.runs.steps

const NO_PR = "inputs.pr_number != ''"
const prCheckout = steps.find((s) => s.uses && s.uses.startsWith('actions/checkout') && s.with && s.with.ref && s.with.ref.includes('inputs.pr_number'))
const claudeMdStep = steps.find((s) => s.name && s.name.startsWith("Load this repo's CLAUDE.md"))
const prNumberCheck = steps.find((s) => s.name === 'Assert pr_number is empty or a number')

function runCheck (value, repo = 'redpanda-data/docs') {
  return execRun(prNumberCheck, { env: { PR_NUMBER: value, REPO: repo } })
}

describe('claude-skill pr_number input', () => {
  it('is optional and defaults to empty', () => {
    expect(action.inputs.pr_number.required).toBe(false)
    expect(action.inputs.pr_number.default).toBe('')
  })

  it('makes repo optional, because only the PR steps use it', () => {
    expect(action.inputs.repo.required).toBe(false)
    expect(action.inputs.repo.default).toBe('')
    const users = steps.filter((s) => JSON.stringify(s).includes('inputs.repo'))
    for (const s of users) {
      expect([prCheckout, claudeMdStep, prNumberCheck]).toContain(s)
    }
  })

  it('rejects a pr_number with no repo', () => {
    const r = runCheck('2972', '')
    expect(r.status).not.toBe(0)
    expect(r.stdout + r.stderr).toMatch(/repo is required when pr_number is set/)
  })

  it('accepts an empty pr_number with no repo', () => {
    expect(runCheck('', '').status).toBe(0)
  })

  it('gates the PR head checkout on a PR being under review', () => {
    expect(prCheckout).toBeDefined()
    expect(prCheckout.if).toBe(NO_PR)
  })

  it('gates the base-branch CLAUDE.md step on a PR being under review', () => {
    expect(claudeMdStep).toBeDefined()
    expect(claudeMdStep.if).toBe(NO_PR)
  })

  it('uses pr_number only in the gated steps and the check', () => {
    const users = steps.filter((s) => JSON.stringify(s).includes('inputs.pr_number'))
    for (const s of users) {
      expect([prCheckout, claudeMdStep, prNumberCheck]).toContain(s)
    }
  })

  it('still checks out the pinned plugin into its own subdirectory, never the workspace root', () => {
    const plugin = steps.find((s) => s.uses && s.uses.startsWith('actions/checkout') && s.with && s.with.repository === 'redpanda-data/docs-team-standards')
    expect(plugin).toBeDefined()
    expect(plugin.if).toBeUndefined()
    expect(plugin.with.path).toBe('.docs-team-standards-plugin')
  })

  it('runs the pr_number check before any step that uses it', () => {
    const idx = (s) => steps.indexOf(s)
    expect(idx(prNumberCheck)).toBeGreaterThanOrEqual(0)
    expect(idx(prNumberCheck)).toBeLessThan(idx(prCheckout))
    expect(idx(prNumberCheck)).toBeLessThan(idx(claudeMdStep))
  })
})

describe('Assert pr_number is empty or a number', () => {
  it('accepts an empty value and says the PR steps are skipped', () => {
    const r = runCheck('')
    expect(r.status).toBe(0)
    expect(r.all).toMatch(/no PR under review/)
  })

  it('accepts a PR number', () => {
    const r = runCheck('2972')
    expect(r.status).toBe(0)
    expect(r.all).not.toMatch(/no PR under review/)
  })

  it.each([
    ['a ref suffix', '1/head'],
    ['letters', '12a'],
    ['a shell payload', '1; echo pwned'],
    ['whitespace', ' 1'],
  ])('rejects %s', (_label, value) => {
    const r = runCheck(value)
    expect(r.status).not.toBe(0)
    expect(r.all).toMatch(/pr_number must be empty or digits only/)
    // The error message echoes the value, so check that the payload did not RUN:
    // a run would print pwned on a line of its own.
    expect(r.all.split('\n')).not.toContain('pwned')
  })
})

describe('the plugin checkout App token', () => {
  const smMint = steps.find((s) => s.id === 'plugin_token_sm')
  const report = steps.find((s) => s.name === "Report the plugin token's source")

  it('gates the Secrets Manager mint on the fetch outcome, not the env context', () => {
    // redpanda-labs and redpanda-solutions have no fallback, so a gate that
    // silently skips here is a 404 at the plugin checkout.
    expect(smMint.if).toBe("steps.app_secret.outcome == 'success'")
    expect(smMint['continue-on-error']).toBe(true)
  })

  it('reports the source after both mints and before the checkout', () => {
    const checkout = steps.find((s) => s.uses && s.uses.startsWith('actions/checkout') && s.with && s.with.path === '.docs-team-standards-plugin')
    const fallback = steps.find((s) => s.id === 'plugin_token')
    expect(steps.indexOf(report)).toBeGreaterThan(steps.indexOf(fallback))
    expect(steps.indexOf(report)).toBeLessThan(steps.indexOf(checkout))
    expect(report.if).toBeUndefined()
  })

  it.each([
    ['Secrets Manager', { SM_TOKEN: 'true', FALLBACK_TOKEN: 'false', SM_MINT: 'success', FALLBACK_MINT: 'skipped' }, /plugin token from Secrets Manager/],
    ['the fallback', { SM_TOKEN: 'false', FALLBACK_TOKEN: 'true', SM_MINT: 'failure', FALLBACK_MINT: 'success' }, /plugin token from the plugin_app_id fallback \(Secrets Manager mint: failure\)/],
    ['github.token', { SM_TOKEN: 'false', FALLBACK_TOKEN: 'false', SM_MINT: 'skipped', FALLBACK_MINT: 'skipped' }, /plugin token from github\.token/],
  ])('names %s as the source', (_label, env, expected) => {
    const r = execRun(report, { env })
    expect(r.status).toBe(0)
    expect(r.all).toMatch(expected)
  })
})

describe('the ADP gateway bearer', () => {
  const mint = steps.find((s) => s.id === 'mint')
  const mintIndex = steps.indexOf(mint)
  const BEARER = 'AWS_BEARER_TOKEN_BEDROCK'

  it('is a step output of the mint, never written to $GITHUB_ENV', () => {
    expect(mint.run).toMatch(/echo "token=\$token" >> "\$GITHUB_OUTPUT"/)
    for (const s of steps) {
      expect(s.run || '').not.toMatch(new RegExp(`${BEARER}=[^\\n]*GITHUB_ENV`))
    }
  })

  it('reaches only the steps that call the model', () => {
    // The plugin checkout, setup-node and the npm install (package lifecycle
    // scripts) run after the mint and must not see it.
    const given = steps.filter((s) => s.env && Object.prototype.hasOwnProperty.call(s.env, BEARER))
    expect(given.map((s) => s.name)).toEqual(['Assert the plugin actually loaded', 'Run skill (1 retry, findings-only)'])
    for (const s of given) {
      expect(s.env[BEARER]).toBe('${{ steps.mint.outputs.token }}')
      expect(steps.indexOf(s)).toBeGreaterThan(mintIndex)
    }
    const install = steps.find((s) => s.name === 'Install Claude Code CLI and stage the plugin')
    expect(steps.indexOf(install)).toBeGreaterThan(mintIndex)
    expect(install.env || {}).not.toHaveProperty(BEARER)
  })
})

/**
 * The run step retries once. An attempt counts as done only when the CLI
 * exits 0 AND writes verdict.json: the v26.1.20 release-notes run exited 0
 * after 7 of its 20 minutes with nothing written, and was never retried.
 *
 * The stub claude takes its outcome per attempt from PLAN (one word per
 * attempt: verdict, none, report, fail, failreport, or killed) and prints a
 * claude-run.json whose result text is SECRET, so the tests can check that
 * the log never carries it. report and failreport also write report.md;
 * killed prints nothing, like an attempt its timeout stopped.
 */
describe('Run skill retry', () => {
  const runStep = steps.find((s) => s.name && s.name.startsWith('Run skill'))

  const stubs = {
    timeout: 'shift; exec "$@"',
    claude: [
      'n=$(( $(cat count 2>/dev/null || echo 0) + 1 )); echo "$n" > count',
      'echo "$*" >> args',
      // What the trace export gave this attempt: every OTEL_ and telemetry
      // variable, one per line, sorted.
      'env | grep -E "^(OTEL_|CLAUDE_CODE_ENABLE_TELEMETRY|CLAUDE_CODE_ENHANCED_TELEMETRY_BETA)" | sort > "otel.$n" || true',
      'outcome=$(echo "$PLAN" | cut -d" " -f"$n")',
      '[ "$outcome" = killed ] && exit 124',
      // With --output-format stream-json the CLI prints one event per line
      // and ends with the result event. With json it prints that object only.
      'case " $* " in *" stream-json "*) echo "{\\"type\\":\\"user\\",\\"message\\":{\\"content\\":[{\\"type\\":\\"tool_result\\",\\"is_error\\":true,\\"content\\":\\"REFUSED\\"}]}}" ;; esac',
      'subtype=success; [ "$outcome" = maxturns ] && subtype=error_max_turns',
      'echo "{\\"type\\":\\"result\\",\\"subtype\\":\\"$subtype\\",\\"is_error\\":false,\\"num_turns\\":$n,\\"duration_ms\\":1,\\"result\\":\\"SECRET\\"}"',
      'case "$outcome" in',
      '  verdict) echo "{}" > "$OUTPUT_DIR/verdict.json" ;;',
      '  report) echo "notes" > "$OUTPUT_DIR/report.md" ;;',
      '  fail|maxturns) exit 1 ;;',
      '  failreport) echo "notes" > "$OUTPUT_DIR/report.md"; exit 1 ;;',
      'esac'
    ].join('\n')
  }

  function run (plan, timeoutMin = '20', extraEnv = {}) {
    return execRun(runStep, {
      stubs,
      files: { 'out/.keep': '' },
      env: {
        MAX_TURNS: '50',
        ...extraEnv,
        PLAN: plan,
        OUTPUT_DIR: 'out',
        TIMEOUT_MIN: timeoutMin,
        PROMPT: 'x',
        GH_READONLY_SHIM: '/nonexistent',
        AWS_BEARER_TOKEN_BEDROCK: 'x'
      }
    })
  }

  it('passes the turn limit to every attempt', () => {
    const r = run('fail verdict', '20', { MAX_TURNS: '50' })
    expect(r.status).toBe(0)
    const lines = r.read('args').trim().split('\n')
    expect(lines).toHaveLength(2)
    for (const l of lines) expect(l).toMatch(/--max-turns 50(\s|$)/)
  })

  // claude -p exits 1 at --max-turns, with subtype error_max_turns. A
  // retry starts from scratch and would spend the same turns again.
  it('does not retry an attempt that hit the turn limit', () => {
    const r = run('maxturns verdict')
    expect(r.status).toBe(0)
    expect(r.read('count').trim()).toBe('1')
    expect(r.outputs.claude_failed).toBe('true')
    expect(r.exists('out/verdict.json')).toBe(false)
    expect(r.all).toMatch(/hit the 50-turn limit — not retrying/)
    expect(r.all).not.toMatch(/retrying once/)
  })

  it('does not retry an attempt that hit the turn limit with trace on', () => {
    const r = run('maxturns verdict', '20', { TRACE: 'true' })
    expect(r.read('count').trim()).toBe('1')
    expect(r.outputs.claude_failed).toBe('true')
  })

  it('still retries a failed exit that was not the turn limit', () => {
    expect(run('fail verdict').read('count').trim()).toBe('2')
  })

  it('defaults to 65 turns', () => {
    expect(action.inputs.max_turns.default).toBe('65')
  })

  describe('the ADP trace export', () => {
    const traced = {
      ADP_TRACES: 'true',
      ADP_OTLP_TRACES_ENDPOINT: 'https://otlp.example/v1/traces',
      TRACE_TASK: 'adoc_review',
      GITHUB_RUN_ID: '7',
      GITHUB_REPOSITORY: 'redpanda-data/docs'
    }

    it('reaches every attempt with traces on, metrics and logs off', () => {
      const r = run('fail verdict', '20', traced)
      expect(r.status).toBe(0)
      for (const n of ['1', '2']) {
        const vars = r.read(`otel.${n}`)
        expect(vars).toContain('CLAUDE_CODE_ENABLE_TELEMETRY=1')
        expect(vars).toContain('CLAUDE_CODE_ENHANCED_TELEMETRY_BETA=1')
        expect(vars).toContain('OTEL_TRACES_EXPORTER=otlp')
        expect(vars).toContain('OTEL_METRICS_EXPORTER=none')
        expect(vars).toContain('OTEL_LOGS_EXPORTER=none')
        expect(vars).toContain('OTEL_EXPORTER_OTLP_TRACES_ENDPOINT=https://otlp.example/v1/traces')
        expect(vars).toContain('OTEL_EXPORTER_OTLP_TRACES_HEADERS=Authorization=Bearer x')
        expect(vars).toContain('OTEL_RESOURCE_ATTRIBUTES=cicd.pipeline.run.id=7,vcs.repository.name=redpanda-data/docs,cicd.pipeline.task.name=adoc_review')
      }
    })

    it('never exports prompts or tool content, even when the job sets the flags', () => {
      const r = run('verdict', '20', {
        ...traced,
        OTEL_LOG_USER_PROMPTS: '1',
        OTEL_LOG_TOOL_DETAILS: '1',
        OTEL_LOG_TOOL_CONTENT: '1'
      })
      expect(r.status).toBe(0)
      expect(r.read('otel.1')).not.toMatch(/OTEL_LOG_/)
    })

    it('keeps the bearer out of claude\'s arguments', () => {
      const r = run('verdict', '20', traced)
      expect(r.read('args')).not.toContain('Bearer')
    })

    it('exports nothing when switched off', () => {
      const r = run('verdict', '20', { ...traced, ADP_TRACES: 'false' })
      expect(r.status).toBe(0)
      expect(r.read('otel.1').trim()).toBe('')
    })

    it('is on by default, on a CLI that sends the conversation id', () => {
      expect(action.inputs.adp_traces.default).toBe('true')
      const [maj, min, patch] = action.inputs.cli_version.default.split('.').map(Number)
      expect(maj * 1e6 + min * 1e3 + patch).toBeGreaterThanOrEqual(2 * 1e6 + 1 * 1e3 + 303)
    })
  })

  it('refuses a turn limit that is not a positive whole number', () => {
    for (const bad of ['', '0', '50 --foo', 'abc']) {
      const r = run('verdict', '20', { MAX_TURNS: bad })
      expect(r.status).not.toBe(0)
      expect(r.exists('count')).toBe(false)
    }
  })

  it.each([
    ['a verdict on the first attempt', 'verdict', '1', 'false'],
    ['no verdict, then a verdict', 'none verdict', '2', 'false'],
    ['no verdict twice', 'none none', '2', 'true'],
    ['a failed exit, then a verdict', 'fail verdict', '2', 'false'],
    ['a failed exit twice', 'fail fail', '2', 'true'],
  ])('handles %s', (_label, plan, attempts, failed) => {
    const r = run(plan)
    expect(r.status).toBe(0)
    expect(r.read('count').trim()).toBe(attempts)
    expect(r.outputs.claude_failed).toBe(failed)
    expect(r.exists('out/verdict.json')).toBe(failed === 'false')
  })

  it('names a clean exit with no verdict in the retry warning', () => {
    expect(run('none verdict').all).toMatch(/exited 0 but wrote no verdict\.json, retrying once/)
    expect(run('fail verdict').all).toMatch(/failed \(exit 1\), retrying once/)
  })

  it('logs how each failed attempt ended, but never the result text', () => {
    const r = run('none none')
    expect(r.all).toMatch(/Claude run: subtype=success is_error=false turns=1 /)
    expect(r.all).toMatch(/Claude run: subtype=success is_error=false turns=2 /)
    expect(r.all).not.toMatch(/SECRET/)
  })

  it('says so when an attempt left no claude-run.json content', () => {
    const r = run('killed killed')
    expect(r.outputs.claude_failed).toBe('true')
    expect(r.all).toMatch(/Claude run: no readable claude-run\.json/)
  })

  // A clean exit with no verdict finished, so the files it wrote stay. A
  // failed exit may have died partway, so its files go.
  it('keeps the report of a last attempt that exited 0 with no verdict', () => {
    const r = run('none report')
    expect(r.outputs.claude_failed).toBe('true')
    expect(r.exists('out/report.md')).toBe(true)
    expect(r.all).toMatch(/wrote no verdict\.json — treating as unavailable/)
  })

  it('removes the report of a last attempt that failed', () => {
    const r = run('fail failreport')
    expect(r.outputs.claude_failed).toBe('true')
    expect(r.exists('out/report.md')).toBe(false)
    expect(r.exists('out/claude-run.json')).toBe(true)
  })

  it('does not show an earlier attempt\'s report beside a later one', () => {
    const r = run('report none')
    expect(r.read('count').trim()).toBe('2')
    expect(r.exists('out/report.md')).toBe(false)
  })

  it.each([
    ['exited 0 with no verdict', 'report', 'exited 0 but wrote no verdict\\.json', true],
    ['failed', 'failreport', 'failed \\(exit 1\\)', false],
  ])('does not retry an attempt that %s when under five minutes remain', (_label, plan, why, kept) => {
    const r = run(plan, '4')
    expect(r.read('count').trim()).toBe('1')
    expect(r.outputs.claude_failed).toBe('true')
    expect(r.all).toMatch(new RegExp(`Claude run ${why} and under 300s .* not retrying`))
    expect(r.exists('out/report.md')).toBe(kept)
  })

  describe('with trace on', () => {
    const traced = (plan) => run(plan, '20', { TRACE: 'true' })

    it('saves every event and keeps claude-run.json in its usual shape', () => {
      const r = traced('verdict')
      expect(r.outputs.claude_failed).toBe('false')
      const events = r.read('out/claude-trace.jsonl').trim().split('\n').map((line) => JSON.parse(line))
      expect(events.map((event) => event.type)).toEqual(['user', 'result'])
      expect(events[0].message.content[0].content).toBe('REFUSED')
      const summary = JSON.parse(r.read('out/claude-run.json'))
      expect(summary.type).toBe('result')
      expect(summary.num_turns).toBe(1)
    })

    it('keeps the trace of an attempt that wrote nothing, which is the run it is for', () => {
      const r = traced('none none')
      expect(r.outputs.claude_failed).toBe('true')
      expect(r.exists('out/claude-trace.jsonl')).toBe(true)
      expect(JSON.parse(r.read('out/claude-run.json')).num_turns).toBe(2)
    })

    it('still fails and retries on a failed exit', () => {
      const r = traced('fail verdict')
      expect(r.read('count').trim()).toBe('2')
      expect(r.outputs.claude_failed).toBe('false')
    })

    it('never prints the trace to the log', () => {
      const r = traced('none none')
      expect(r.all).not.toMatch(/REFUSED|SECRET/)
    })
  })

  it('writes no trace unless asked', () => {
    const r = run('verdict')
    expect(r.exists('out/claude-trace.jsonl')).toBe(false)
  })
})
