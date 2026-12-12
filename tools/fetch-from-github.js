const fs = require('fs');
const path = require('path');

// Use shared Octokit client
function loadOctokit() {
  const octokit = require('../cli-utils/octokit-client');
  return octokit;
}

async function saveFile(content, saveDir, filename) {
  await fs.promises.mkdir(saveDir, { recursive: true });
  const target = path.join(saveDir, filename);
  await fs.promises.writeFile(target, content);
  console.log(`Saved: ${target}`);
}

/**
 * Read a single file's contents from a getContent response.
 *
 * The GitHub contents API only inlines (base64) files up to 1 MB. For a larger
 * file it returns `encoding: "none"` with an empty `content` field, so decoding
 * `content` yields an empty string with no error. Re-request the path with the
 * raw media type, which streams files up to 100 MB.
 *
 * @param {object} octokit - Octokit client
 * @param {object} params - getContent params ({ owner, repo, path, ref? })
 * @param {object} data - the getContent response data for the file
 * @returns {Promise<string>} the file contents
 */
async function readFileContent(octokit, params, data) {
  if (data.encoding === 'base64') {
    // Covers normal files and empty files (content is "").
    return Buffer.from(data.content || '', 'base64').toString();
  }
  // Encoding is "none" (file larger than 1 MB) or otherwise not inlined.
  const raw = await octokit.repos.getContent({
    ...params,
    mediaType: { format: 'raw' },
  });
  // With the raw media type, octokit returns the file body as `data`.
  const body = typeof raw.data === 'string' ? raw.data : Buffer.from(raw.data).toString();
  // A fulfilled raw request does not prove the body downloaded. If the response
  // body read fails mid-stream, the request layer can resolve with an empty
  // string. Saving that would recreate the silent 0-byte file this fallback
  // exists to avoid, so reject an empty body when the metadata reports bytes.
  if (body.length === 0 && data.size > 0) {
    throw new Error(`Empty response body for ${params.path} (expected ${data.size} bytes)`);
  }
  return body;
}

/**
 * Fetch file or directory from GitHub repository
 * @param {string} owner - Repository owner (for example, "redpanda-data")
 * @param {string} repo - Repository name (for example, "redpanda-operator")
 * @param {string} remotePath - Path to file or directory in repository
 * @param {string} saveDir - Local directory to save files to
 * @param {string} [customFilename] - Optional custom filename (for single files)
 * @param {string} [ref=null] - Git ref (branch, tag, or commit SHA). Defaults to repository's default branch if null
 * @returns {Promise<void>}
 */
async function fetchFromGithub(owner, repo, remotePath, saveDir, customFilename, ref = null) {
  const octokit = await loadOctokit();

  try {
    const params = { owner, repo, path: remotePath };
    if (ref) {
      params.ref = ref;
    }
    const resp = await octokit.repos.getContent(params);
    if (Array.isArray(resp.data)) {
      // directory
      for (const item of resp.data) {
        if (item.type === 'file') {
          await fetchFromGithub(owner, repo, item.path, saveDir, customFilename, ref);
        } else if (item.type === 'dir') {
          // For directories, maintain the directory structure
          const nestedDir = path.join(saveDir, path.basename(item.path));
          await fetchFromGithub(owner, repo, item.path, nestedDir, null, ref);
        }
      }
    } else {
      // single file
      const content = await readFileContent(octokit, params, resp.data);
      const filename = customFilename || path.basename(resp.data.path);
      await saveFile(content, saveDir, filename);
    }
  } catch (error) {
    if (error.status === 403 && error.message.includes('rate limit')) {
      throw new Error(`GitHub API rate limit exceeded. Consider using a token via VBOT_GITHUB_API_TOKEN environment variable.`);
    } else if (error.status === 404) {
      throw new Error(`Path not found: ${remotePath} in ${owner}/${repo}`);
    } else {
      throw new Error(`Failed to fetch from GitHub: ${error.message}`);
    }
  }
}

module.exports = fetchFromGithub
