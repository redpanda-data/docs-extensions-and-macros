const getLatestConnect = require('../../../extensions/version-fetcher/get-latest-connect')

const release = (tag_name, { draft = false, prerelease = false } = {}) => ({ tag_name, draft, prerelease })

describe('getLatestConnect', () => {
  let github
  let logger

  beforeEach(() => {
    github = { rest: { repos: { listReleases: jest.fn(), getLatestRelease: jest.fn() } } }
    logger = { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() }
  })

  const mockReleases = (releases) => github.rest.repos.listReleases.mockResolvedValue({ data: releases })

  // DOC-2929: GitHub marked v4.115.6 Latest because it was published last.
  it('returns the highest stable release, not the newest one, when a patch to an older line ships last', async () => {
    mockReleases([release('v4.115.6'), release('v4.123.0'), release('v4.122.0'), release('v4.115.5')])

    await expect(getLatestConnect(github, 'redpanda-data', 'connect', logger)).resolves.toBe('v4.123.0')
    expect(github.rest.repos.getLatestRelease).not.toHaveBeenCalled()
    expect(github.rest.repos.listReleases).toHaveBeenCalledWith({
      owner: 'redpanda-data',
      repo: 'connect',
      per_page: getLatestConnect.RELEASE_PAGE_SIZE,
      page: 1
    })
  })

  it('compares versions numerically, not as strings', async () => {
    mockReleases([release('v4.9.0'), release('v4.10.0'), release('v4.100.0')])

    await expect(getLatestConnect(github, 'redpanda-data', 'connect', logger)).resolves.toBe('v4.100.0')
  })

  it('skips a higher draft, a release flagged as a prerelease, and a prerelease tag', async () => {
    mockReleases([
      release('v4.125.0', { draft: true }),
      release('v4.124.0', { prerelease: true }),
      release('v4.124.0-rc1'),
      release('v4.123.0')
    ])

    await expect(getLatestConnect(github, 'redpanda-data', 'connect', logger)).resolves.toBe('v4.123.0')
  })

  it('ignores tags that are not versions and keeps the tag as GitHub spells it', async () => {
    mockReleases([release('nightly'), release('latest'), { draft: false }, null, release('4.123.0')])

    await expect(getLatestConnect(github, 'redpanda-data', 'connect', logger)).resolves.toBe('4.123.0')
  })

  it('returns null when no stable release is listed', async () => {
    mockReleases([release('v4.124.0-rc1'), release('v4.125.0', { draft: true })])

    await expect(getLatestConnect(github, 'redpanda-data', 'connect', logger)).resolves.toBeNull()
  })

  it('returns null and logs the error when the lookup fails', async () => {
    const error = Object.assign(new Error('Not Found'), { status: 404 })
    github.rest.repos.listReleases.mockRejectedValue(error)

    await expect(getLatestConnect(github, 'redpanda-data', 'connect', logger)).resolves.toBeNull()
    expect(github.rest.repos.listReleases).toHaveBeenCalledTimes(1)
    expect(logger.error).toHaveBeenCalledWith(error)
  })

  // The client's own retry plugin handles transient failures. A second retry
  // layer here would stack backoffs and retry rate limits that the client
  // deliberately does not, delaying the git-tag fallback.
  it('makes one call on a rate limit or a server error, leaving retries to the client', async () => {
    for (const error of [
      Object.assign(new Error('API rate limit exceeded'), { status: 403 }),
      Object.assign(new Error('Too Many Requests'), { status: 429 }),
      Object.assign(new Error('Bad Gateway'), { status: 502 })
    ]) {
      github.rest.repos.listReleases.mockReset().mockRejectedValue(error)

      await expect(getLatestConnect(github, 'redpanda-data', 'connect', logger)).resolves.toBeNull()
      expect(github.rest.repos.listReleases).toHaveBeenCalledTimes(1)
    }
  })

  it('logs to the console when no logger is passed', async () => {
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {})
    try {
      github.rest.repos.listReleases.mockRejectedValue(new Error('boom'))

      await expect(getLatestConnect(github, 'redpanda-data', 'connect')).resolves.toBeNull()
      expect(spy).toHaveBeenCalledTimes(1)
    } finally {
      spy.mockRestore()
    }
  })
})
