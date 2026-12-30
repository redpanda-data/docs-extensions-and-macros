'use strict';

const { raiseListenerLimit } = require('./util/raise-listener-limit')

const { toMarkdownUrl } = require('../extension-utils/url-utils');
const {
  stripMarkdownMetadata,
  componentsWithExports,
  buildPageIndexes,
  getLlmsAskPath,
  renderPageIndexSection,
  unlinkSelfReferences,
} = require('../extension-utils/llms-utils');

/**
 * Extracts markdown from llms.adoc page and generates AI-friendly documentation exports.
 *
 * This extension:
 * 1. Adds site-url attribute to home component:
 *    - In preview builds (PREVIEW=true): Uses DEPLOY_PRIME_URL
 *    - In production builds: Uses playbook.site.url
 * 2. Finds llms page in home component (after AsciiDoc processing)
 * 3. Gets the markdown content from page.markdownContents (set by convert-to-markdown extension)
 * 4. Unpublishes the HTML page
 * 5. Places llms.txt (markdown) at site root
 * 6. Generates llms-full.txt with markdown from latest versions of all components
 * 7. Generates component-specific full.txt files (e.g., redpanda-full.txt, cloud-full.txt)
 * 8. Generates page index files (<version root>/llms.txt) for every published component
 *    version, split by URL directory to stay under the size limit, and links each
 *    one from the root llms.txt so every page is one hop from the root index
 *
 * Must run after convert-to-markdown extension to access page.markdownContents.
 */
module.exports.register = function () {
  raiseListenerLimit(this)
  const logger = this.getLogger('convert-llms-to-txt-extension');
  let siteUrl = '';
  let askPath = '';

  // Add site-url attribute to home component
  this.on('playbookBuilt', ({ playbook }) => {
    // In preview builds, always use the deploy preview URL
    if (process.env.PREVIEW === 'true' && process.env.DEPLOY_PRIME_URL) {
      siteUrl = process.env.DEPLOY_PRIME_URL;
      logger.info(`Using deploy preview URL: ${siteUrl}`);
    } else {
      siteUrl = playbook.site?.url || 'https://docs.redpanda.com';
      logger.info(`Using site URL: ${siteUrl}`);
    }
    // Normalize: strip trailing slashes to avoid double slashes in URL concatenation
    siteUrl = siteUrl.replace(/\/+$/, '');
    askPath = getLlmsAskPath(playbook);
  });

  this.on('contentClassified', ({ contentCatalog }) => {
    // Add site-url attribute to home component
    const homeComponent = contentCatalog.getComponents().find(c => c.name === 'home');
    if (homeComponent && homeComponent.versions) {
      homeComponent.versions.forEach(version => {
        if (!version.asciidoc) version.asciidoc = {};
        if (!version.asciidoc.attributes) version.asciidoc.attributes = {};
        version.asciidoc.attributes['site-url'] = siteUrl;
        logger.debug(`Added site-url attribute to home component: ${siteUrl}`);
      });
    }
  });

  // Run after pagesComposed so convert-to-markdown has already run
  this.on('beforePublish', ({ contentCatalog, siteCatalog }) => {
    // Find llms.adoc page in home component (after markdown conversion)
    const llmsPage = contentCatalog.findBy({
      component: 'home',
      family: 'page',
    }).find(page => page.src.stem === 'llms');

    if (!llmsPage) {
      logger.warn('No llms page found, skipping llms.txt generation');
    } else {
      logger.info(`Found llms page: ${llmsPage.src.path}`);
      logger.info(`Has markdownContents: ${!!llmsPage.markdownContents}`);
      logger.info(`Has out: ${!!llmsPage.out}`);
      try {
        // The convert-to-markdown extension has already processed this page
        // and stored the markdown in page.markdownContents
        if (!llmsPage.markdownContents) {
          throw new Error('No markdown content found on llms page. Ensure convert-to-markdown extension runs before this extension.');
        }

        let content = llmsPage.markdownContents.toString('utf8');
        logger.info(`Extracted ${content.length} bytes of markdown content`);

        // Strip metadata added by convert-to-markdown extension using shared helper
        // These reference the unpublished /home/llms/ URL which doesn't make sense for llms.txt
        content = stripMarkdownMetadata(content);
        logger.debug(`Stripped metadata, now ${content.length} bytes`);

        // Fix URLs: convert em dashes back to double hyphens and remove invisible characters
        // The markdown converter applies smart typography that turns -- into — (em dash)
        // and inserts zero-width spaces (U+200B) and other invisible Unicode characters
        // This breaks URLs like deploy-preview-159--redpanda-documentation.netlify.app
        // Fix URLs in parentheses (actual hrefs)
        content = content.replace(/\(https?:\/\/[^)]*[—\u200B-\u200D\uFEFF][^)]*\)/g, (match) => {
          return match
            .replace(/—/g, '--')
            .replace(/[\u200B-\u200D\uFEFF]/g, '');
        });
        // Fix URLs in square brackets (link text)
        content = content.replace(/\[https?:\/\/[^\]]*[—\u200B-\u200D\uFEFF][^\]]*\]/g, (match) => {
          return match
            .replace(/—/g, '--')
            .replace(/[\u200B-\u200D\uFEFF]/g, '');
        });
        logger.debug('Fixed em dashes and invisible characters in URLs');

        // Unpublish the HTML page FIRST (following unpublish-pages pattern)
        if (llmsPage.out) {
          if (!siteCatalog.unpublishedPages) siteCatalog.unpublishedPages = [];
          if (llmsPage.pub?.url) {
            siteCatalog.unpublishedPages.push(llmsPage.pub.url);
          }
          delete llmsPage.out;
          logger.info('Unpublished llms HTML page');
        }

        content = unlinkSelfReferences(content, siteUrl);

        // Store cleaned markdown content for adding after llms-full.txt
        llmsPage.llmsTxtContent = content;

      } catch (err) {
        logger.error(`Failed to extract markdown from llms page: ${err.message}`);
        logger.debug(err.stack);
      }
    }

    // Generate llms-full.txt - aggregate markdown from latest version of each component
    logger.info('Generating llms-full.txt from latest version pages with markdown...');

    // Get all components and identify latest versions
    const components = contentCatalog.getComponents();
    const latestVersions = new Set();

    components.forEach(component => {
      // Find the latest version (non-prerelease if available, otherwise the first version)
      const latest = component.latest || component.versions[0];
      if (latest) {
        latestVersions.add(`${component.name}@${latest.version}`);
        logger.debug(`Latest version for ${component.name}: ${latest.version}`);
      }
    });

    // Filter pages to only include latest versions
    const allPages = contentCatalog.getPages((p) => p.markdownContents);
    const pages = allPages.filter(page => {
      const pageKey = `${page.src.component}@${page.src.version}`;
      return latestVersions.has(pageKey);
    });

    if (!allPages.length) {
      logger.warn('No pages with markdown content found, skipping llms.txt generation');
      return;
    }

    // The full exports cover the latest versions only, but page indexes cover
    // every published version, so an empty latest set skips only the exports.
    const componentGroups = new Map();
    if (!pages.length) {
      logger.warn('No pages with markdown content found in latest versions, skipping llms-full.txt generation');
    } else {
      logger.info(`Filtered to ${pages.length} pages from ${latestVersions.size} latest component versions (from ${allPages.length} total pages)`);

      let fullContent = `# Redpanda Documentation - Full Markdown Export\n\n`;
      fullContent += `> This file contains all documentation pages in markdown format for AI agent consumption.\n`;
      fullContent += `> Generated from ${pages.length} pages on ${new Date().toISOString()}\n`;
      fullContent += `> Site: ${siteUrl}\n\n`;
      fullContent += `## About This Export\n\n`;
      fullContent += `This export includes only the **latest version** of each component's documentation:\n`;
      components.forEach(component => {
        const latest = component.latest || component.versions[0];
        if (latest) {
          fullContent += `- **${component.title}**: version ${latest.version}\n`;
        }
      });
      fullContent += `\n`;
      fullContent += `### AI-Friendly Documentation Formats\n\n`;
      fullContent += `We provide multiple formats optimized for AI consumption:\n\n`;
      fullContent += `- **${siteUrl}/llms.txt**: Curated overview following the llms.txt standard - start here for a quick introduction\n`;
      fullContent += `- **${siteUrl}/llms-full.txt**: Complete documentation export (this file) - comprehensive reference with all pages\n`;
      fullContent += `- **Component-specific exports**: Focused documentation for individual products:\n`;
      // Only advertise exports for components that actually have pages — a
      // `<name>-full.txt` is generated per component below, so listing corpus-less
      // landing/utility components (e.g. data-platform, self-managed, search) would
      // point the AI index at a 404.
      componentsWithExports(components, pages).forEach(component => {
        fullContent += `  - \`${siteUrl}/${component.name}-full.txt\`: ${component.title}\n`;
      });
      fullContent += `- **Individual markdown pages**: Each HTML page has a corresponding .md file (e.g., \`/docs/page.html\` → \`/docs/page.md\`)\n\n`;
      fullContent += `### Accessing Versioned Content\n\n`;
      fullContent += `For components with versioned documentation (like Redpanda Self-Managed), older versions can be accessed by replacing the version segment in the URL:\n`;
      fullContent += `- Latest: \`${siteUrl}/current/page-path\`\n`;
      fullContent += `- Specific version: \`${siteUrl}/24.3/page-path\`, \`${siteUrl}/25.1/page-path\`, etc.\n\n`;
      fullContent += `Available versioned components: ${components.filter(c => c.versions.length > 1).map(c => c.name).join(', ')}\n\n`;
      fullContent += `---\n\n`;

      // Sort pages by URL for consistent ordering
      pages.sort((a, b) => {
        const urlA = a.pub?.url || '';
        const urlB = b.pub?.url || '';
        return urlA.localeCompare(urlB);
      });

      pages.forEach((page, index) => {
        const mdUrl = page.pub?.url ? toMarkdownUrl(page.pub.url) : '';
        const pageUrl = mdUrl ? `${siteUrl}${mdUrl}` : 'unknown';
        const pageTitle = page.asciidoc?.doctitle || page.src?.stem || 'Untitled';

        fullContent += `# Page ${index + 1}: ${pageTitle}\n\n`;
        fullContent += `**URL**: ${pageUrl}\n\n`;
        fullContent += `---\n\n`;
        // Strip metadata (directive, source comments) from page content
        fullContent += stripMarkdownMetadata(page.markdownContents);
        fullContent += `\n\n---\n\n`;
      });

      // Add llms-full.txt to site root
      siteCatalog.addFile({
        contents: Buffer.from(fullContent, 'utf8'),
        out: { path: 'llms-full.txt' },
      });
      logger.info(`Generated llms-full.txt with ${pages.length} pages`);

      // Generate component-specific full.txt files
      logger.info('Generating component-specific full.txt files...');

      // Group pages by component
      pages.forEach(page => {
        const componentName = page.src.component;
        if (!componentGroups.has(componentName)) {
          componentGroups.set(componentName, []);
        }
        componentGroups.get(componentName).push(page);
      });

      // Generate a full.txt file for each component
      componentGroups.forEach((componentPages, componentName) => {
        const component = components.find(c => c.name === componentName);
        if (!component) return;

        const latest = component.latest || component.versions[0];
        if (!latest) return;

        // Sort pages by URL for consistent ordering
        componentPages.sort((a, b) => {
          const urlA = a.pub?.url || '';
          const urlB = b.pub?.url || '';
          return urlA.localeCompare(urlB);
        });

        let componentContent = `# ${component.title} - Full Markdown Export\n\n`;
        componentContent += `> This file contains all ${component.title} documentation pages in markdown format for AI agent consumption.\n`;
        componentContent += `> Generated from ${componentPages.length} pages on ${new Date().toISOString()}\n`;
        componentContent += `> Component: ${component.name} | Version: ${latest.version}\n`;
        componentContent += `> Site: ${siteUrl}\n\n`;
        componentContent += `## About This Export\n\n`;
        componentContent += `This export includes the **latest version** (${latest.version}) of the ${component.title} documentation.\n\n`;
        componentContent += `### AI-Friendly Documentation Formats\n\n`;
        componentContent += `We provide multiple formats optimized for AI consumption:\n\n`;
        componentContent += `- **${siteUrl}/llms.txt**: Curated overview of all Redpanda documentation\n`;
        componentContent += `- **${siteUrl}/llms-full.txt**: Complete documentation export with all components\n`;
        componentContent += `- **${siteUrl}/${componentName}-full.txt**: This file - ${component.title} documentation only\n`;
        componentContent += `- **Individual markdown pages**: Each HTML page has a corresponding .md file\n\n`;

        if (component.versions.length > 1) {
          componentContent += `### Accessing Older Versions\n\n`;
          componentContent += `This component has versioned documentation. Older versions can be accessed by replacing the version segment in the URL:\n`;
          componentContent += `- Latest: \`${siteUrl}/current/page-path\`\n`;
          componentContent += `- Specific version: \`${siteUrl}/24.3/page-path\`, \`${siteUrl}/25.1/page-path\`, etc.\n\n`;
        }

        componentContent += `---\n\n`;

        // Add all pages
        componentPages.forEach((page, index) => {
          const mdUrl = page.pub?.url ? toMarkdownUrl(page.pub.url) : '';
          const pageUrl = mdUrl ? `${siteUrl}${mdUrl}` : 'unknown';
          const pageTitle = page.asciidoc?.doctitle || page.src?.stem || 'Untitled';

          componentContent += `# Page ${index + 1}: ${pageTitle}\n\n`;
          componentContent += `**URL**: ${pageUrl}\n\n`;
          componentContent += `---\n\n`;
          // Strip metadata (directive, source comments) from page content
          componentContent += stripMarkdownMetadata(page.markdownContents);
          componentContent += `\n\n---\n\n`;
        });

        // Add component-specific full.txt file to site root
        siteCatalog.addFile({
          contents: Buffer.from(componentContent, 'utf8'),
          out: { path: `${componentName}-full.txt` },
        });
        logger.info(`Generated ${componentName}-full.txt with ${componentPages.length} pages`);
      });
    }

    // Generate page index files for every published version (not only the latest),
    // so the llms.txt tree lists every page the sitemap lists.
    const pageIndexes = buildPageIndexes({
      pages: allPages,
      components,
      siteUrl,
      toMarkdownUrl,
      askPath,
    });
    pageIndexes.forEach((index) => {
      siteCatalog.addFile({
        contents: Buffer.from(index.contents, 'utf8'),
        out: { path: index.path },
      });
    });
    const indexedPageCount = pageIndexes.reduce((n, index) => n + index.pageCount, 0);
    logger.info(`Generated ${pageIndexes.length} page index files covering ${indexedPageCount} pages`);

    // Add llms.txt to site root (using content extracted earlier)
    if (llmsPage && llmsPage.llmsTxtContent) {
      logger.info('Adding llms.txt to site root');

      // Target: Stay under 50K chars (agent-friendly docs spec limit)
      const MAX_LLMS_TXT_CHARS = 45000; // Leave buffer below 50K
      let llmsTxtContent = llmsPage.llmsTxtContent;

      // Check if base content already exceeds limit
      if (llmsTxtContent.length >= MAX_LLMS_TXT_CHARS) {
        logger.warn(`Base llms.txt content (${llmsTxtContent.length} chars) exceeds ${MAX_LLMS_TXT_CHARS} char limit, truncating`);
        // Truncate at last newline before limit to avoid cutting mid-line or mid-URL
        llmsTxtContent = truncateAtNewline(llmsTxtContent, MAX_LLMS_TXT_CHARS - 100) + '\n\n[Content truncated due to size limits]';
      }

      // The page index list is never truncated: an index missing from the root
      // leaves its pages unreachable from llms.txt.
      if (pageIndexes.length) {
        llmsTxtContent = llmsTxtContent + '\n\n' + renderPageIndexSection(pageIndexes, components);
        if (llmsTxtContent.length >= MAX_LLMS_TXT_CHARS) {
          logger.warn(`llms.txt with page index list is ${llmsTxtContent.length} chars, over the ${MAX_LLMS_TXT_CHARS} char target. Shorten the llms page or raise the per-index size limit.`);
        }
      }

      // Generate navigation section with component sitemaps and key sections
      const navSection = generateNavigationSection(siteUrl, contentCatalog, components);

      // Calculate available space for navigation section
      const availableSpace = MAX_LLMS_TXT_CHARS - llmsTxtContent.length - 2; // -2 for \n\n separator

      if (availableSpace >= navSection.length) {
        // Full navigation section fits
        llmsTxtContent = llmsTxtContent + '\n\n' + navSection;
        logger.info(`Injected full navigation section (${navSection.length} chars)`);
      } else if (availableSpace > 500) {
        // Partial navigation section - truncate at last newline to avoid cutting mid-line or mid-URL
        const truncatedNav = truncateAtNewline(navSection, availableSpace - 50) + '\n\n[Navigation truncated due to size limits]';
        llmsTxtContent = llmsTxtContent + '\n\n' + truncatedNav;
        logger.warn(`Truncated navigation section from ${navSection.length} to ${truncatedNav.length} chars`);
      } else {
        logger.warn(`Skipping navigation injection - only ${availableSpace} chars available`);
      }

      logger.info(`Final llms.txt size: ${llmsTxtContent.length} chars`);

      siteCatalog.addFile({
        contents: Buffer.from(llmsTxtContent, 'utf8'),
        out: { path: 'llms.txt' },
      });
      logger.info('Successfully added llms.txt');

      // Add llms.txt to sitemap with git dates
      try {
        // Build a map of filename -> most recent git modified date
        const gitDates = new Map();

        // llms.txt uses the llms page's git modified date
        if (llmsPage.asciidoc?.attributes?.['page-git-modified-date']) {
          gitDates.set('llms.txt', llmsPage.asciidoc.attributes['page-git-modified-date']);
        }

        // llms-full.txt uses the most recent modified date from all pages
        if (pages.length > 0) {
          const mostRecent = getMostRecentGitDate(pages);
          if (mostRecent) {
            gitDates.set('llms-full.txt', mostRecent);
          }
        }

        // Component-specific files use most recent from that component
        componentGroups.forEach((componentPages, componentName) => {
          const mostRecent = getMostRecentGitDate(componentPages);
          if (mostRecent) {
            gitDates.set(`${componentName}-full.txt`, mostRecent);
          }
        });

        pageIndexes.forEach((index) => {
          if (index.lastModified) gitDates.set(index.path, index.lastModified);
        });

        addToSitemap(contentCatalog, siteCatalog, siteUrl, gitDates, logger);
      } catch (err) {
        logger.warn(`Failed to add llms.txt to sitemap: ${err.message}`);
      }
    } else {
      logger.warn('llms.txt not generated - page not found or no content extracted');
    }
  });
};

/**
 * Get the most recent git modified date from a collection of pages
 */
function getMostRecentGitDate(pages) {
  let mostRecent = null;

  for (const page of pages) {
    const gitDate = page.asciidoc?.attributes?.['page-git-modified-date'];
    if (gitDate) {
      const date = new Date(gitDate);
      if (!mostRecent || date > mostRecent) {
        mostRecent = date;
      }
    }
  }

  return mostRecent ? mostRecent.toISOString() : null;
}

/**
 * Add llms.txt and all -full.txt files to sitemap by creating a separate sitemap-llms.xml
 * and adding it to the main sitemap index
 *
 * @param {Object} contentCatalog - Antora content catalog (source pages)
 * @param {Object} siteCatalog - Antora site catalog (output files)
 * @param {string} siteUrl - Base site URL
 * @param {Map<string, string>} gitDates - Map of filename -> ISO date string from git history
 * @param {Object} logger - Logger instance
 */
function addToSitemap(contentCatalog, siteCatalog, siteUrl, gitDates, logger) {
  const now = new Date().toISOString();

  // Find all llms .txt files in the site catalog
  const llmsFiles = siteCatalog.getFiles()
    .filter(file => {
      const filename = file.out.path;
      return filename === 'llms.txt' ||
             filename === 'llms-full.txt' ||
             filename.endsWith('-full.txt') ||
             /(^|\/)llms(-\d+)?\.txt$/.test(filename);
    })
    .map(file => file.out.path)
    .sort(); // Sort for consistent ordering

  logger.info(`Found ${llmsFiles.length} llms files to add to sitemap: ${llmsFiles.join(', ')}`);

  // Create sitemap-llms.xml with all llms files
  const urlEntries = llmsFiles.map(filename => {
    // Use git date if available, otherwise fall back to build time
    const lastmod = gitDates.get(filename) || now;
    return `  <url>
    <loc>${siteUrl}/${filename}</loc>
    <lastmod>${lastmod}</lastmod>
    <changefreq>daily</changefreq>
    <priority>1.0</priority>
  </url>`;
  }).join('\n');

  const llmsSitemapXml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urlEntries}
</urlset>`;

  siteCatalog.addFile({
    contents: Buffer.from(llmsSitemapXml, 'utf8'),
    out: { path: 'sitemap-llms.xml' },
  });
  logger.info(`Created sitemap-llms.xml with ${llmsFiles.length} entries`);

  // Find and update the main sitemap index
  const sitemapIndex = siteCatalog.getFiles().find(file =>
    file.out.path === 'sitemap.xml'
  );

  if (!sitemapIndex) {
    logger.warn('Main sitemap.xml not found, cannot add llms sitemap to index');
    return;
  }

  // Parse and update the sitemap index
  let sitemapIndexXml = sitemapIndex.contents.toString('utf8');

  // Add lastmod to all existing component sitemaps for consistency
  sitemapIndexXml = addLastmodToComponentSitemaps(contentCatalog, siteCatalog, sitemapIndexXml, siteUrl, logger);

  // Check if sitemap-llms.xml is already in the index
  if (sitemapIndexXml.includes('sitemap-llms.xml')) {
    logger.debug('sitemap-llms.xml already in sitemap index');
    // Update the index with modified component sitemaps even if llms sitemap exists
    sitemapIndex.contents = Buffer.from(sitemapIndexXml, 'utf8');
    return;
  }

  // Find the most recent date from all llms files for the sitemap-llms.xml lastmod
  let sitemapLastmod = now;
  if (gitDates.size > 0) {
    const dates = Array.from(gitDates.values()).map(d => new Date(d));
    const mostRecent = new Date(Math.max(...dates));
    sitemapLastmod = mostRecent.toISOString();
  }

  // Add sitemap-llms.xml entry before the closing </sitemapindex> tag
  const llmsSitemapEntry = `  <sitemap>
    <loc>${siteUrl}/sitemap-llms.xml</loc>
    <lastmod>${sitemapLastmod}</lastmod>
  </sitemap>
</sitemapindex>`;

  sitemapIndexXml = sitemapIndexXml.replace('</sitemapindex>', llmsSitemapEntry);

  // Update the sitemap index in the catalog
  sitemapIndex.contents = Buffer.from(sitemapIndexXml, 'utf8');
  logger.info('Added sitemap-llms.xml to main sitemap index');
}

/**
 * Add lastmod to all component sitemaps in the sitemap index for consistency
 * Also updates the component sitemaps themselves to use git dates instead of build time
 *
 * @param {Object} contentCatalog - Antora content catalog (source pages with git dates)
 * @param {Object} siteCatalog - Antora site catalog (output files including sitemaps)
 * @param {string} sitemapIndexXml - The sitemap index XML content
 * @param {string} siteUrl - Base site URL for matching URLs
 * @param {Object} logger - Logger instance
 */
function addLastmodToComponentSitemaps(contentCatalog, siteCatalog, sitemapIndexXml, siteUrl, logger) {
  // Build a map of URL -> git date from all pages
  const urlToGitDate = new Map();
  const allPages = contentCatalog.getPages();

  allPages.forEach(page => {
    if (page.pub?.url && page.asciidoc?.attributes?.['page-git-modified-date']) {
      const gitDate = page.asciidoc.attributes['page-git-modified-date'];
      const url = `${siteUrl}${page.pub.url}`;
      urlToGitDate.set(url, gitDate);
    }
  });

  logger.info(`Built URL -> git date map with ${urlToGitDate.size} entries`);
  if (urlToGitDate.size > 0 && urlToGitDate.size < 20) {
    urlToGitDate.forEach((date, url) => {
      logger.debug(`  ${url} -> ${date}`);
    });
  }

  // Find all component sitemap XML files
  const componentSitemaps = siteCatalog.getFiles()
    .filter(file => {
      const path = file.out.path;
      return path.startsWith('sitemap-') &&
             path.endsWith('.xml') &&
             path !== 'sitemap-llms.xml';
    });

  logger.debug(`Found ${componentSitemaps.length} component sitemaps to update with git dates`);

  // For each component sitemap, update URLs with git dates and find the most recent
  componentSitemaps.forEach(sitemapFile => {
    const filename = sitemapFile.out.path;
    let xml = sitemapFile.contents.toString('utf8');
    const dates = [];
    let updatedCount = 0;

    // Update each URL in the sitemap with its git date if available
    xml = xml.replace(
      /<url>\s*<loc>([^<]+)<\/loc>\s*<lastmod>([^<]+)<\/lastmod>\s*<\/url>/g,
      (match, url, oldDate) => {
        const gitDate = urlToGitDate.get(url);
        if (gitDate) {
          updatedCount++;
          dates.push(new Date(gitDate));
          return `<url>\n<loc>${url}</loc>\n<lastmod>${gitDate}</lastmod>\n</url>`;
        } else {
          // Keep original date
          try {
            dates.push(new Date(oldDate));
          } catch (e) {
            // Skip invalid dates
          }
          return match;
        }
      }
    );

    // Update the sitemap file in the catalog
    sitemapFile.contents = Buffer.from(xml, 'utf8');
    logger.info(`Updated sitemap ${filename}: ${updatedCount} URLs with git dates, ${dates.length} total dates`);

    if (dates.length === 0) {
      logger.debug(`No dates found in ${filename}`);
      return;
    }

    // Find the most recent date
    const mostRecent = new Date(Math.max(...dates));
    const lastmod = mostRecent.toISOString();

    // Update the sitemap index entry to include/update lastmod
    // Match various patterns since Antora might have different formatting
    const locPattern = new RegExp(
      `(<loc>[^<]*/${filename.replace(/\./g, '\\.')}</loc>)(?:\\s*<lastmod>[^<]*</lastmod>)?\\s*</sitemap>`,
      'g'
    );

    sitemapIndexXml = sitemapIndexXml.replace(
      locPattern,
      `$1\n    <lastmod>${lastmod}</lastmod>\n  </sitemap>`
    );

    logger.debug(`Updated lastmod to ${lastmod} for ${filename} in index`);
  });

  return sitemapIndexXml;
}

/**
 * Truncate content at the last newline before the specified limit.
 * This avoids cutting mid-line or mid-URL which would produce malformed output.
 *
 * @param {string} content - Content to truncate
 * @param {number} maxLength - Maximum length
 * @returns {string} Truncated content ending at a newline boundary
 */
function truncateAtNewline(content, maxLength) {
  if (content.length <= maxLength) {
    return content;
  }
  const truncated = content.slice(0, maxLength);
  const lastNewline = truncated.lastIndexOf('\n');
  if (lastNewline > 0) {
    return truncated.slice(0, lastNewline);
  }
  // Fallback: no newline found, return as-is
  return truncated;
}

/**
 * Generate a comprehensive navigation section for llms.txt
 * This improves llms-txt-freshness score by providing pathways to all documentation
 *
 * Dynamically generates navigation from the content catalog - no hardcoded URLs.
 *
 * @param {string} siteUrl - Base site URL
 * @param {Object} contentCatalog - Antora content catalog
 * @param {Array} components - Array of component objects
 * @returns {string} Markdown navigation section
 */
function generateNavigationSection(siteUrl, contentCatalog, components) {
  let nav = `## Complete documentation index\n\n`;
  nav += `For comprehensive page listings, use the sitemaps:\n\n`;
  nav += `- [sitemap.md](${siteUrl}/sitemap.md) - Main sitemap index with all documentation\n`;
  nav += `- [sitemap-all.md](${siteUrl}/sitemap-all.md) - Combined listing of all documentation pages\n\n`;

  // Generate component sitemaps dynamically
  nav += `### Component sitemaps\n\n`;
  const internalComponents = ['home', 'shared', 'search', 'api'];
  components.forEach(component => {
    // Skip internal/utility components
    if (internalComponents.includes(component.name)) return;
    nav += `- [${component.title}](${siteUrl}/sitemap-${component.name}.md)\n`;
  });

  // Generate key sections dynamically from Antora's navigation structure
  nav += `\n### Key documentation sections\n\n`;

  components.forEach(component => {
    // Skip internal/utility components
    const internalComponents = ['home', 'shared', 'search', 'api'];
    if (internalComponents.includes(component.name)) return;

    const latest = component.latest || component.versions[0];
    if (!latest) return;

    // Get top-level navigation items from the component's navigation tree
    // Falls back to pages for components without nav (like Labs)
    const navItems = getTopLevelNavItems(contentCatalog, component, latest);

    if (navItems.length === 0) return;

    nav += `**${component.title}:**\n`;
    navItems.forEach(item => {
      if (item.url) {
        const mdUrl = toMarkdownUrl(item.url);
        nav += `- [${item.content}](${siteUrl}${mdUrl})\n`;
      }
    });
    nav += `\n`;
  });

  return nav;
}

/**
 * Get top-level navigation items from a component version.
 * First tries the navigation tree (from nav.adoc), then falls back to pages.
 *
 * @param {Object} contentCatalog - Antora content catalog
 * @param {Object} component - Component object
 * @param {Object} componentVersion - Component version object
 * @returns {Array} Array of {content, url} objects
 */
function getTopLevelNavItems(contentCatalog, component, componentVersion) {
  const navigation = componentVersion.navigation;

  // If component has navigation, use it
  if (navigation && Array.isArray(navigation) && navigation.length > 0) {
    const topLevelItems = [];

    navigation.forEach(navTree => {
      if (!navTree.items || !Array.isArray(navTree.items)) return;

      navTree.items.forEach(item => {
        if (item.url) {
          topLevelItems.push({
            content: item.content || 'Untitled',
            url: item.url,
          });
        } else if (item.content && item.items && item.items.length > 0) {
          const firstChild = item.items[0];
          if (firstChild && firstChild.url) {
            topLevelItems.push({
              content: item.content,
              url: firstChild.url,
            });
          }
        }
      });
    });

    if (topLevelItems.length > 0) {
      return topLevelItems.slice(0, 10);
    }
  }

  // Fallback: get pages directly from content catalog (for components like Labs)
  const pages = contentCatalog.findBy({
    component: component.name,
    version: componentVersion.version,
    family: 'page',
  });

  // The solutions component has no nav.adoc either, but every step page would crowd out the
  // list; the overviews (page-layout: solution) are the entry points.
  const isSolutionEntry = component.name === 'solutions'
    ? (page) => page.asciidoc?.attributes?.['page-layout'] === 'solution'
    : () => true;

  // Return published pages with URLs, sorted by title. `page.out` is gone on
  // pages an extension unpublished (unpublish-pages, solutions-catalog drafts).
  return pages
    .filter(page => page.out && page.pub?.url && isSolutionEntry(page))
    .map(page => ({
      content: page.asciidoc?.navtitle || page.asciidoc?.doctitle || page.src.stem,
      url: page.pub.url,
    }))
    .sort((a, b) => a.content.localeCompare(b.content))
    .slice(0, 10);
}

module.exports.getTopLevelNavItems = getTopLevelNavItems
