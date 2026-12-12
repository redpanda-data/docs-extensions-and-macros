const fs = require('fs')
const os = require('os')
const path = require('path')

jest.mock('../../cli-utils/octokit-client', () => ({}))

const { isAlreadyDocumented } = require('../../tools/redpanda-connect/rpcn-connector-docs-handler.js')

describe('isAlreadyDocumented', () => {
  let dataDir

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rpcn-already-'))
  })

  afterEach(() => {
    fs.rmSync(dataDir, { recursive: true, force: true })
  })

  const writeDiff = (from, to) =>
    fs.writeFileSync(path.join(dataDir, `connect-diff-${from}_to_${to}.json`), '{}')

  it('is true for a rerun after the release PR merged', () => {
    // rp-connect-docs on 2026-11-30: a v4.115.3 patch release dispatched with
    // no version, after #611 had shipped 4.119.0 -> 4.120.0.
    writeDiff('4.119.0', '4.120.0')
    expect(isAlreadyDocumented({
      dataDir, oldVersion: '4.119.0', newVersion: '4.120.0', latestDocumentedVersion: '4.120.0',
    })).toBe(true)
  })

  it('is false for a real release, where Antora still points at the old version', () => {
    expect(isAlreadyDocumented({
      dataDir, oldVersion: '4.119.0', newVersion: '4.120.0', latestDocumentedVersion: '4.119.0',
    })).toBe(false)
  })

  it('is false when Antora points at the new version but the diff is not committed', () => {
    expect(isAlreadyDocumented({
      dataDir, oldVersion: '4.119.0', newVersion: '4.120.0', latestDocumentedVersion: '4.120.0',
    })).toBe(false)
  })

  it('is false when only a diff from a different base exists', () => {
    writeDiff('4.118.0', '4.120.0')
    expect(isAlreadyDocumented({
      dataDir, oldVersion: '4.119.0', newVersion: '4.120.0', latestDocumentedVersion: '4.120.0',
    })).toBe(false)
  })

  it('leaves matching versions to the existing versionsMatch path', () => {
    writeDiff('4.120.0', '4.120.0')
    expect(isAlreadyDocumented({
      dataDir, oldVersion: '4.120.0', newVersion: '4.120.0', latestDocumentedVersion: '4.120.0',
    })).toBe(false)
  })

  it('is false without both versions', () => {
    expect(isAlreadyDocumented({
      dataDir, oldVersion: null, newVersion: '4.120.0', latestDocumentedVersion: '4.120.0',
    })).toBe(false)
  })
})
