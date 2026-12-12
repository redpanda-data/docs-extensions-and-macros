'use strict';

/**
 * Unit tests for tools/fetch-from-github.js.
 *
 * These mock the shared Octokit client so no real GitHub request runs. The
 * key case is a file larger than 1 MB: the contents API does not inline it
 * (encoding "none", empty content), so the fetch must fall back to the raw
 * media type instead of writing an empty file.
 */

jest.mock('../../cli-utils/octokit-client', () => ({
  repos: {
    getContent: (...args) => mockGetContent(...args),
  },
}));

const fs = require('fs');
const os = require('os');
const path = require('path');

const mockGetContent = jest.fn();
const fetchFromGithub = require('../../tools/fetch-from-github');

function b64(s) {
  return Buffer.from(s, 'utf8').toString('base64');
}

let saveDir;

beforeEach(() => {
  mockGetContent.mockReset();
  saveDir = fs.mkdtempSync(path.join(os.tmpdir(), 'fetch-from-github-'));
});

afterEach(() => {
  fs.rmSync(saveDir, { recursive: true, force: true });
});

describe('fetchFromGithub single file', () => {
  test('writes a small file from inlined base64 content', async () => {
    mockGetContent.mockResolvedValueOnce({
      data: { type: 'file', path: 'proto/spec.yaml', encoding: 'base64', content: b64('openapi: 3.1.0\n') },
    });

    await fetchFromGithub('redpanda-data', 'cloudv2', 'proto/spec.yaml', saveDir, 'spec.yaml');

    expect(fs.readFileSync(path.join(saveDir, 'spec.yaml'), 'utf8')).toBe('openapi: 3.1.0\n');
    // No raw fallback for a small file.
    expect(mockGetContent).toHaveBeenCalledTimes(1);
  });

  test('falls back to the raw media type for a file larger than 1 MB', async () => {
    const big = 'openapi: 3.1.0\n' + 'x'.repeat(2048);
    // First call: contents API returns no inlined content for the large file.
    mockGetContent.mockResolvedValueOnce({
      data: { type: 'file', path: 'proto/big.yaml', encoding: 'none', content: '' },
    });
    // Second call: raw media type returns the file body as data.
    mockGetContent.mockResolvedValueOnce({ data: big });

    await fetchFromGithub('redpanda-data', 'cloudv2', 'proto/big.yaml', saveDir, 'big.yaml');

    expect(fs.readFileSync(path.join(saveDir, 'big.yaml'), 'utf8')).toBe(big);
    expect(mockGetContent).toHaveBeenCalledTimes(2);
    // The fallback asks for the raw media type.
    expect(mockGetContent.mock.calls[1][0]).toMatchObject({ mediaType: { format: 'raw' } });
  });

  test('passes the ref through to both the metadata and raw requests', async () => {
    mockGetContent.mockResolvedValueOnce({
      data: { type: 'file', path: 'proto/big.yaml', encoding: 'none', content: '' },
    });
    mockGetContent.mockResolvedValueOnce({ data: 'body' });

    await fetchFromGithub('redpanda-data', 'cloudv2', 'proto/big.yaml', saveDir, 'big.yaml', 'abc123');

    expect(mockGetContent.mock.calls[0][0]).toMatchObject({ ref: 'abc123' });
    expect(mockGetContent.mock.calls[1][0]).toMatchObject({ ref: 'abc123', mediaType: { format: 'raw' } });
  });

  test('throws, and writes nothing, when the raw body is empty but the file has size', async () => {
    // A mid-stream body read failure can resolve the raw request with an empty
    // string. Saving that would recreate the silent 0-byte file.
    mockGetContent.mockResolvedValueOnce({
      data: { type: 'file', path: 'proto/big.yaml', encoding: 'none', content: '', size: 1503339 },
    });
    mockGetContent.mockResolvedValueOnce({ data: '' });

    await expect(
      fetchFromGithub('redpanda-data', 'cloudv2', 'proto/big.yaml', saveDir, 'big.yaml')
    ).rejects.toThrow(/Empty response body/);

    expect(fs.existsSync(path.join(saveDir, 'big.yaml'))).toBe(false);
  });

  test('saves a genuinely empty file (size 0) without a raw fallback', async () => {
    // The inline empty-file path is unchanged: a 0-byte file is base64 with
    // empty content and size 0, so it never reaches the raw guard.
    mockGetContent.mockResolvedValueOnce({
      data: { type: 'file', path: 'proto/empty.txt', encoding: 'base64', content: '', size: 0 },
    });

    await fetchFromGithub('redpanda-data', 'cloudv2', 'proto/empty.txt', saveDir, 'empty.txt');

    expect(fs.readFileSync(path.join(saveDir, 'empty.txt'), 'utf8')).toBe('');
    expect(mockGetContent).toHaveBeenCalledTimes(1);
  });
});

describe('fetchFromGithub directory', () => {
  test('recurses into a directory listing and writes each file', async () => {
    // First call: directory listing.
    mockGetContent.mockResolvedValueOnce({
      data: [
        { type: 'file', path: 'proto/a.yaml' },
        { type: 'file', path: 'proto/b.yaml' },
      ],
    });
    // Then one call per file.
    mockGetContent.mockResolvedValueOnce({
      data: { type: 'file', path: 'proto/a.yaml', encoding: 'base64', content: b64('A') },
    });
    mockGetContent.mockResolvedValueOnce({
      data: { type: 'file', path: 'proto/b.yaml', encoding: 'base64', content: b64('B') },
    });

    await fetchFromGithub('redpanda-data', 'cloudv2', 'proto', saveDir);

    expect(fs.readFileSync(path.join(saveDir, 'a.yaml'), 'utf8')).toBe('A');
    expect(fs.readFileSync(path.join(saveDir, 'b.yaml'), 'utf8')).toBe('B');
  });
});
