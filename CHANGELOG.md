# Changelog

## [5.78.0](https://github.com/redpanda-data/docs-extensions-and-macros/compare/v5.77.1...v5.78.0) (2026-12-29)


### Features

* **doc-strings-review:** send the trusted docs MCP client key ([#479](https://github.com/redpanda-data/docs-extensions-and-macros/issues/479)) ([328486e](https://github.com/redpanda-data/docs-extensions-and-macros/commit/328486e37ee776ba84186ff2832d96b825b9dfa8))


### Bug fixes

* **rpk-docs:** keep * and __ literal in code spans and notes out of summaries ([#618](https://github.com/redpanda-data/docs-extensions-and-macros/issues/618)) ([9c7dd3f](https://github.com/redpanda-data/docs-extensions-and-macros/commit/9c7dd3f33ad216ac50527b4b3618ab5bda60ac63))


### Reusable workflows and CI

* **doc-strings-review:** pin the writing standard fetch to a commit SHA ([#526](https://github.com/redpanda-data/docs-extensions-and-macros/issues/526)) ([e746933](https://github.com/redpanda-data/docs-extensions-and-macros/commit/e74693381de5864bf5d4b0fd1d8372c649b76a52))
* **doc-strings-review:** skip the docs MCP config step on draft PRs ([#617](https://github.com/redpanda-data/docs-extensions-and-macros/issues/617)) ([b8e9ce9](https://github.com/redpanda-data/docs-extensions-and-macros/commit/b8e9ce93961a440bf24977b164bd5f4a5d075a80))
* skip Netlify builds of main ([#611](https://github.com/redpanda-data/docs-extensions-and-macros/issues/611)) ([e242ed4](https://github.com/redpanda-data/docs-extensions-and-macros/commit/e242ed43842eb7d93c18b7a85be0f700e57ab42f))

## [5.77.1](https://github.com/redpanda-data/docs-extensions-and-macros/compare/v5.77.0...v5.77.1) (2026-12-23)


### Bug fixes

* **rpk-docs:** end an enumeration at the item after "or" or "and" ([#607](https://github.com/redpanda-data/docs-extensions-and-macros/issues/607)) ([8a84ae0](https://github.com/redpanda-data/docs-extensions-and-macros/commit/8a84ae0285e57ab710d294613d0a0307f64cedb0))

## [5.77.0](https://github.com/redpanda-data/docs-extensions-and-macros/compare/v5.76.1...v5.77.0) (2026-12-23)


### Features

* **doc-tools:** add get-connect-version command ([#491](https://github.com/redpanda-data/docs-extensions-and-macros/issues/491)) ([fb7c9f9](https://github.com/redpanda-data/docs-extensions-and-macros/commit/fb7c9f95598bd6e8153973dedcf2b8838231d7d2))
* **rpk-docs:** render-level output checks ([#584](https://github.com/redpanda-data/docs-extensions-and-macros/issues/584)) ([a6276f5](https://github.com/redpanda-data/docs-extensions-and-macros/commit/a6276f5802d8b31547d764d5e91d4e527edf64a8))

## [5.76.1](https://github.com/redpanda-data/docs-extensions-and-macros/compare/v5.76.0...v5.76.1) (2026-12-21)


### Reusable workflows and CI

* remove the Owner Merge caller ([#603](https://github.com/redpanda-data/docs-extensions-and-macros/issues/603)) ([951d575](https://github.com/redpanda-data/docs-extensions-and-macros/commit/951d575ac4981479f9253a96c72e1feb6d498b59))

## [5.76.0](https://github.com/redpanda-data/docs-extensions-and-macros/compare/v5.75.1...v5.76.0) (2026-12-18)


### Features

* **doc-strings-review:** one review per PR, one comment per issue ([#489](https://github.com/redpanda-data/docs-extensions-and-macros/issues/489)) ([af70005](https://github.com/redpanda-data/docs-extensions-and-macros/commit/af7000542a3418c92ce9127722259a1e6bc1bb87))

## [5.75.1](https://github.com/redpanda-data/docs-extensions-and-macros/compare/v5.75.0...v5.75.1) (2026-12-17)


### Bug fixes

* **helm-spec:** convert docs URLs to xrefs against the docs checkout ([#601](https://github.com/redpanda-data/docs-extensions-and-macros/issues/601)) ([d4992f4](https://github.com/redpanda-data/docs-extensions-and-macros/commit/d4992f41388e605052874368fca669e089f8c266))

## [5.75.0](https://github.com/redpanda-data/docs-extensions-and-macros/compare/v5.74.0...v5.75.0) (2026-12-16)


### Features

* add property catalog macro and reference page filter bar ([#512](https://github.com/redpanda-data/docs-extensions-and-macros/issues/512)) ([e42c655](https://github.com/redpanda-data/docs-extensions-and-macros/commit/e42c6556cea94271b18a27e7836f92302afac909))


### Bug fixes

* **docs-pr-review:** pin claude-skill to [#587](https://github.com/redpanda-data/docs-extensions-and-macros/issues/587)'s merge SHA ([#600](https://github.com/redpanda-data/docs-extensions-and-macros/issues/600)) ([877e279](https://github.com/redpanda-data/docs-extensions-and-macros/commit/877e2795f64c23a38489ad56cadfcc4c2ac3eea9))

## [5.74.0](https://github.com/redpanda-data/docs-extensions-and-macros/compare/v5.73.0...v5.74.0) (2026-12-14)


### Features

* adopt the meaning badges in macros and templates ([#511](https://github.com/redpanda-data/docs-extensions-and-macros/issues/511)) ([bf4b8ba](https://github.com/redpanda-data/docs-extensions-and-macros/commit/bf4b8ba4ac4dabf5e3e5128a3123ab19034933a4))


### Bug fixes

* **rpcn:** wait for a fresh release's docs asset, and keep Bloblang's Cloud flag honest ([#547](https://github.com/redpanda-data/docs-extensions-and-macros/issues/547)) ([47ef28a](https://github.com/redpanda-data/docs-extensions-and-macros/commit/47ef28a1f7a4b12be4c99138edf878217f2895ee))

## [5.73.0](https://github.com/redpanda-data/docs-extensions-and-macros/compare/v5.72.0...v5.73.0) (2026-12-14)


### Features

* add a metrics surface to the overrides audit ([#535](https://github.com/redpanda-data/docs-extensions-and-macros/issues/535)) ([8368b92](https://github.com/redpanda-data/docs-extensions-and-macros/commit/8368b92fc7f2ba4f5f22fdec8c95bd86d1724a6c))
* enforce the metrics schemas where the files are written ([#539](https://github.com/redpanda-data/docs-extensions-and-macros/issues/539)) ([2c3bc17](https://github.com/redpanda-data/docs-extensions-and-macros/commit/2c3bc17fc310bf7c872a0dbb040971a71ed5bb5d))
* **reference-values:** --diff fails only on lines the branch changed ([#550](https://github.com/redpanda-data/docs-extensions-and-macros/issues/550)) ([46d95e6](https://github.com/redpanda-data/docs-extensions-and-macros/commit/46d95e6285ea3d649815dfa30384d88bf4c331cf))
* **rpk-docs:** DOC-2736 add --resave-snapshot for overrides-only re-renders ([#580](https://github.com/redpanda-data/docs-extensions-and-macros/issues/580)) ([a1b8ef5](https://github.com/redpanda-data/docs-extensions-and-macros/commit/a1b8ef55079c51be5eada28c5a3c6aec593eb3f4))
* **rpk-docs:** list new command groups in the stub sync summary ([#570](https://github.com/redpanda-data/docs-extensions-and-macros/issues/570)) ([9ebbb6a](https://github.com/redpanda-data/docs-extensions-and-macros/commit/9ebbb6a704b8fd7ae8d2b5991b27c7fa1177ccd1))


### Bug fixes

* **rpk-docs:** close code spans before a possessive, and keep plugin names whole ([#562](https://github.com/redpanda-data/docs-extensions-and-macros/issues/562)) ([e95c941](https://github.com/redpanda-data/docs-extensions-and-macros/commit/e95c941d301b960fe56d804d864816dea4a7b39e))
* **rpk-docs:** keep dot-folder paths and quoted flag values whole ([#565](https://github.com/redpanda-data/docs-extensions-and-macros/issues/565)) ([a1b0b84](https://github.com/redpanda-data/docs-extensions-and-macros/commit/a1b0b84a9e5aac4c89b70ef3ff7a805f0300ebad))
* **rpk-docs:** override validation and section handling ([#583](https://github.com/redpanda-data/docs-extensions-and-macros/issues/583)) ([80fd13d](https://github.com/redpanda-data/docs-extensions-and-macros/commit/80fd13d1f017ced08a4f02e17e71f960bd52bc6e))
* **rpk-docs:** plugin handling integrity ([#582](https://github.com/redpanda-data/docs-extensions-and-macros/issues/582)) ([e406f59](https://github.com/redpanda-data/docs-extensions-and-macros/commit/e406f599fef09763189743a11057ac0bf0a3a461))
* **rpk-docs:** quick generator rendering fixes ([#581](https://github.com/redpanda-data/docs-extensions-and-macros/issues/581)) ([bd9b115](https://github.com/redpanda-data/docs-extensions-and-macros/commit/bd9b1152ec5972ef3f20e9c0388755b9c984ea74))
* **rpk-docs:** structural formatter fixes ([#585](https://github.com/redpanda-data/docs-extensions-and-macros/issues/585)) ([9d9030a](https://github.com/redpanda-data/docs-extensions-and-macros/commit/9d9030a9a86a54b9361cb27e7788f99bc80495ca))
* **vendor:** sync Vale styles and page templates from docs-team-standards ([#597](https://github.com/redpanda-data/docs-extensions-and-macros/issues/597)) ([4640aa3](https://github.com/redpanda-data/docs-extensions-and-macros/commit/4640aa3f0e6e95d9b3453f6f0a3fef62cad36445))


### Reusable workflows and CI

* **docs-pr-review:** Sonnet for every pass, a 50-turn limit, and ADP traces ([#587](https://github.com/redpanda-data/docs-extensions-and-macros/issues/587)) ([bde80b7](https://github.com/redpanda-data/docs-extensions-and-macros/commit/bde80b7067ee1f2294166d237d3d63df33fabb79))

## [5.72.0](https://github.com/redpanda-data/docs-extensions-and-macros/compare/v5.71.0...v5.72.0) (2026-12-12)


### Features

* add metric overrides that cover a gap and retire themselves ([#534](https://github.com/redpanda-data/docs-extensions-and-macros/issues/534)) ([e1a085a](https://github.com/redpanda-data/docs-extensions-and-macros/commit/e1a085a000eb210fd6c2e41bbb10e68a05c889e0))
* **bundle-openapi:** add schema-registry and http-proxy surfaces ([#522](https://github.com/redpanda-data/docs-extensions-and-macros/issues/522)) ([12f13ee](https://github.com/redpanda-data/docs-extensions-and-macros/commit/12f13ee386beac9fc30eac06b5a8a49fbefbdab1))
* check every metrics run against the metrics in source ([#532](https://github.com/redpanda-data/docs-extensions-and-macros/issues/532)) ([1c778c1](https://github.com/redpanda-data/docs-extensions-and-macros/commit/1c778c1a6920396c6b9224ff473346a1eb30df63))
* **enterprise-features:** report inline license checks as gating changes ([#588](https://github.com/redpanda-data/docs-extensions-and-macros/issues/588)) ([253e0d4](https://github.com/redpanda-data/docs-extensions-and-macros/commit/253e0d41ff254da0b421feab58d653596afb6550))
* **llms:** advertise an ask endpoint from site.keys.llms-ask-path ([#563](https://github.com/redpanda-data/docs-extensions-and-macros/issues/563)) ([90ce95a](https://github.com/redpanda-data/docs-extensions-and-macros/commit/90ce95a3db879a1b8a29bc6d346030f383fc8bb8))
* record what a cluster needs before it exports each metric ([#533](https://github.com/redpanda-data/docs-extensions-and-macros/issues/533)) ([0c01471](https://github.com/redpanda-data/docs-extensions-and-macros/commit/0c01471f0398de7bb8245cbeeec3bc003a8b94d0))
* scrape every metric family a cluster can export ([#531](https://github.com/redpanda-data/docs-extensions-and-macros/issues/531)) ([34b3e68](https://github.com/redpanda-data/docs-extensions-and-macros/commit/34b3e68a70e8549ea2900bd6dcc35e208cb9e717))


### Bug fixes

* **algolia-indexer:** delete every stale Doc and Lab record ([#586](https://github.com/redpanda-data/docs-extensions-and-macros/issues/586)) ([fdce2a4](https://github.com/redpanda-data/docs-extensions-and-macros/commit/fdce2a4d352a142e612c2242f400be0c8e48adf2))
* **check-metadata:** accept a glossterm target written as the term ID ([#594](https://github.com/redpanda-data/docs-extensions-and-macros/issues/594)) ([ac4a6ca](https://github.com/redpanda-data/docs-extensions-and-macros/commit/ac4a6ca6cface0dfae599bc9c9b9082ad7f88d2c))
* clear glossterm and context-switcher build warnings ([#592](https://github.com/redpanda-data/docs-extensions-and-macros/issues/592)) ([aeef935](https://github.com/redpanda-data/docs-extensions-and-macros/commit/aeef9357853fc8decc01251796738f6de41deb4b))
* **connect:** use the highest stable Connect release, not GitHub's Latest ([#596](https://github.com/redpanda-data/docs-extensions-and-macros/issues/596)) ([089c993](https://github.com/redpanda-data/docs-extensions-and-macros/commit/089c993175ff6e8d14563aa4df19c74e39a3735c))
* **fetch:** fetch files larger than 1 MB from GitHub ([#595](https://github.com/redpanda-data/docs-extensions-and-macros/issues/595)) ([db4d6a8](https://github.com/redpanda-data/docs-extensions-and-macros/commit/db4d6a8b8377855251b236f04a65fe83ed2fd791))
* **lint-screenshots:** read named alt, block only on what the PR changed, spare baselines ([#542](https://github.com/redpanda-data/docs-extensions-and-macros/issues/542)) ([37dc257](https://github.com/redpanda-data/docs-extensions-and-macros/commit/37dc25718acb7b0cce6cd5be9e60834241eecac7))
* **rpcn:** skip regenerating a Connect version that is already documented ([#574](https://github.com/redpanda-data/docs-extensions-and-macros/issues/574)) ([de701e3](https://github.com/redpanda-data/docs-extensions-and-macros/commit/de701e365041702fa0778d2086f069ded65cd387))
* **rpcn:** write Connect's int64 defaults exactly ([#548](https://github.com/redpanda-data/docs-extensions-and-macros/issues/548)) ([6444a4c](https://github.com/redpanda-data/docs-extensions-and-macros/commit/6444a4caf13fc24304db99fc978a95b2463394ec))
* **rpk-docs:** tag manifest examples as yaml or json ([#579](https://github.com/redpanda-data/docs-extensions-and-macros/issues/579)) ([2814a76](https://github.com/redpanda-data/docs-extensions-and-macros/commit/2814a765d897ac97c8dd553840b7fb03d8d6a0ec))


### Reusable workflows and CI

* drop the unused Slack review listener ([#589](https://github.com/redpanda-data/docs-extensions-and-macros/issues/589)) ([69d3c0c](https://github.com/redpanda-data/docs-extensions-and-macros/commit/69d3c0cc11108b9a05f4b740795cae83f5ee534c))

## [5.71.0](https://github.com/redpanda-data/docs-extensions-and-macros/compare/v5.70.0...v5.71.0) (2026-12-09)


### Features

* **enterprise-features:** check property claims in manual entries ([#506](https://github.com/redpanda-data/docs-extensions-and-macros/issues/506)) ([082938b](https://github.com/redpanda-data/docs-extensions-and-macros/commit/082938bab328b4a3f5ea527b7238109689b234af))
* **reference-values:** report Connect components a Cloud example cannot run ([#564](https://github.com/redpanda-data/docs-extensions-and-macros/issues/564)) ([1aa659f](https://github.com/redpanda-data/docs-extensions-and-macros/commit/1aa659f293bb21c2c7fbd32baf1fa79a27ffabd1))


### Bug fixes

* **component-catalog:** match the badge legend definitions to Connect ([#517](https://github.com/redpanda-data/docs-extensions-and-macros/issues/517)) ([18296b3](https://github.com/redpanda-data/docs-extensions-and-macros/commit/18296b3546b89b36edac73bfdeb1227ad289ee57))
* **lint-screenshots:** report alt text over the length limit as a warning ([#523](https://github.com/redpanda-data/docs-extensions-and-macros/issues/523)) ([895515f](https://github.com/redpanda-data/docs-extensions-and-macros/commit/895515f7dcfd6067720d868884b2f51839376bc6))
* **metrics:** leave the hand-curated reference pages alone unless asked ([#518](https://github.com/redpanda-data/docs-extensions-and-macros/issues/518)) ([fcadeaa](https://github.com/redpanda-data/docs-extensions-and-macros/commit/fcadeaaaa48d334bb5769c023285151af5949733))
* **rpk-docs:** escape pipes in flag type cells ([#590](https://github.com/redpanda-data/docs-extensions-and-macros/issues/590)) ([91f26db](https://github.com/redpanda-data/docs-extensions-and-macros/commit/91f26db5b8176282f18de8b3312cdceba8cf1657))
* **rpk-docs:** give the rpk source build time for a cold module download ([#566](https://github.com/redpanda-data/docs-extensions-and-macros/issues/566)) ([7aafa79](https://github.com/redpanda-data/docs-extensions-and-macros/commit/7aafa79f579006729cf526dbb765dda780d9f1c8))

## [5.70.0](https://github.com/redpanda-data/docs-extensions-and-macros/compare/v5.69.0...v5.70.0) (2026-12-05)


### Features

* operator flag reference, opflag and opflagval macros, and an operator lint-strings surface ([#559](https://github.com/redpanda-data/docs-extensions-and-macros/issues/559)) ([9719ee9](https://github.com/redpanda-data/docs-extensions-and-macros/commit/9719ee923bcef33493496ff086922095373d14f3))
* publish the glossary as terms.json and report undefined glossterm targets ([#568](https://github.com/redpanda-data/docs-extensions-and-macros/issues/568)) ([9a7a716](https://github.com/redpanda-data/docs-extensions-and-macros/commit/9a7a7165c3b4ed15ac5e8957d57528ee6b29c45d))


### Reusable workflows and CI

* add the Owner Merge caller ([#572](https://github.com/redpanda-data/docs-extensions-and-macros/issues/572)) ([9c63a92](https://github.com/redpanda-data/docs-extensions-and-macros/commit/9c63a929cede6c20e1174d453dbc9d6a3998b33d))

## [5.69.0](https://github.com/redpanda-data/docs-extensions-and-macros/compare/v5.68.1...v5.69.0) (2026-12-04)


### Features

* doc impact from cloudv2 install packs and watched paths ([#575](https://github.com/redpanda-data/docs-extensions-and-macros/issues/575)) ([7f67468](https://github.com/redpanda-data/docs-extensions-and-macros/commit/7f67468fb17b09837814b17a198e963e8e2a242b))

## [5.68.1](https://github.com/redpanda-data/docs-extensions-and-macros/compare/v5.68.0...v5.68.1) (2026-12-03)


### Reusable workflows and CI

* **docs-pr-review:** run best-fit and ticket-delta reviews on Sonnet 5 ([#571](https://github.com/redpanda-data/docs-extensions-and-macros/issues/571)) ([7b34f73](https://github.com/redpanda-data/docs-extensions-and-macros/commit/7b34f7321518be5e59197f56f1844d6b83247d2a))

## [5.68.0](https://github.com/redpanda-data/docs-extensions-and-macros/compare/v5.67.2...v5.68.0) (2026-11-24)


### Features

* add metric: and metricval: macros ([#530](https://github.com/redpanda-data/docs-extensions-and-macros/issues/530)) ([956c14d](https://github.com/redpanda-data/docs-extensions-and-macros/commit/956c14d224ffbb269d6be466f8e58a10590afc1d))


### Bug fixes

* **docs-pr-review:** port the check-metadata hardening from docs-team-standards ([#528](https://github.com/redpanda-data/docs-extensions-and-macros/issues/528)) ([4daa8d5](https://github.com/redpanda-data/docs-extensions-and-macros/commit/4daa8d5035bd61a5b6fde6d251e1e578b618d9dc))
* **k8s-release-notes:** add the Helm repository before updating it ([#551](https://github.com/redpanda-data/docs-extensions-and-macros/issues/551)) ([a88f88c](https://github.com/redpanda-data/docs-extensions-and-macros/commit/a88f88cc14a9d8754a9814f95883c3d235941279))


### Reusable workflows and CI

* add an optional tool trace to the claude-skill action ([#557](https://github.com/redpanda-data/docs-extensions-and-macros/issues/557)) ([c023218](https://github.com/redpanda-data/docs-extensions-and-macros/commit/c0232184ff3942fff16bd67522ffd9e94bb6cb21))
* weekly report of how often doc-strings review suggestions are taken ([#504](https://github.com/redpanda-data/docs-extensions-and-macros/issues/504)) ([d3cb0d3](https://github.com/redpanda-data/docs-extensions-and-macros/commit/d3cb0d3a85e98d33522abdc26aa5e2b909c8526e))

## [5.67.2](https://github.com/redpanda-data/docs-extensions-and-macros/compare/v5.67.1...v5.67.2) (2026-11-21)


### Bug fixes

* resolve moved property anchors and quiet expected build warnings ([#556](https://github.com/redpanda-data/docs-extensions-and-macros/issues/556)) ([053abbb](https://github.com/redpanda-data/docs-extensions-and-macros/commit/053abbb6b88414300658c61aaad381f80a49b13b))
* **vendor:** sync Vale styles and page templates from docs-team-standards ([#554](https://github.com/redpanda-data/docs-extensions-and-macros/issues/554)) ([9e4f7d9](https://github.com/redpanda-data/docs-extensions-and-macros/commit/9e4f7d9e44efb3f85f3811a18fd6f05f65c2b582))

## [5.67.1](https://github.com/redpanda-data/docs-extensions-and-macros/compare/v5.67.0...v5.67.1) (2026-11-20)


### Bug fixes

* **rpk-docs:** keep multi-column help tables as written ([#549](https://github.com/redpanda-data/docs-extensions-and-macros/issues/549)) ([5264e6a](https://github.com/redpanda-data/docs-extensions-and-macros/commit/5264e6a15efdafcd25421c596a14b57a62300382))
* **vendor:** sync Vale styles and page templates from docs-team-standards ([#475](https://github.com/redpanda-data/docs-extensions-and-macros/issues/475)) ([d99ca8f](https://github.com/redpanda-data/docs-extensions-and-macros/commit/d99ca8f743d46691005fa45c81ad2979fb5fb760))

## [5.67.0](https://github.com/redpanda-data/docs-extensions-and-macros/compare/v5.66.2...v5.67.0) (2026-11-20)


### Features

* add a source inventory and reconcile check for metrics ([#527](https://github.com/redpanda-data/docs-extensions-and-macros/issues/527)) ([0ee2f02](https://github.com/redpanda-data/docs-extensions-and-macros/commit/0ee2f021b7b97a1cad9e27914ead72877f170298))
* generate release notes for the Redpanda Operator and Helm charts ([#519](https://github.com/redpanda-data/docs-extensions-and-macros/issues/519)) ([931107c](https://github.com/redpanda-data/docs-extensions-and-macros/commit/931107c7afe3ccd4585966857312f8ca5c3163cf))
* warn on deprecated property mentions and add deprecated=ok to every reference macro ([#520](https://github.com/redpanda-data/docs-extensions-and-macros/issues/520)) ([cd8d1de](https://github.com/redpanda-data/docs-extensions-and-macros/commit/cd8d1de2ed2adc0bbf6a7ab67456a3a35a393825))
* write a family-level metrics dataset ([#529](https://github.com/redpanda-data/docs-extensions-and-macros/issues/529)) ([5eeaecf](https://github.com/redpanda-data/docs-extensions-and-macros/commit/5eeaecfc5a5414ae6d4a0d64d4913fb2cb9ebee9))


### Reusable workflows and CI

* bump the docs-team-standards pin in docs-review ([#540](https://github.com/redpanda-data/docs-extensions-and-macros/issues/540)) ([a64d1e2](https://github.com/redpanda-data/docs-extensions-and-macros/commit/a64d1e270dd0607f1d85ad75983d4ad14ca3e6dd))

## [5.66.2](https://github.com/redpanda-data/docs-extensions-and-macros/compare/v5.66.1...v5.66.2) (2026-11-20)


### Bug fixes

* **release-notes:** insert the floor version on a page that lacks it ([#544](https://github.com/redpanda-data/docs-extensions-and-macros/issues/544)) ([0d2c7b0](https://github.com/redpanda-data/docs-extensions-and-macros/commit/0d2c7b09099286510ee90cd99fdd4213c6c7dd0b))

## [5.66.1](https://github.com/redpanda-data/docs-extensions-and-macros/compare/v5.66.0...v5.66.1) (2026-11-18)


### Reusable workflows and CI

* pin the property extractor tests to ubuntu-24.04 ([#536](https://github.com/redpanda-data/docs-extensions-and-macros/issues/536)) ([9116451](https://github.com/redpanda-data/docs-extensions-and-macros/commit/9116451eadf5e20f29aed76a9038a8e86aa13d2a))

## [5.66.0](https://github.com/redpanda-data/docs-extensions-and-macros/compare/v5.65.0...v5.66.0) (2026-11-18)


### Features

* let a registry entry stay out of the licensing table (in-table: false) ([#537](https://github.com/redpanda-data/docs-extensions-and-macros/issues/537)) ([1cf1905](https://github.com/redpanda-data/docs-extensions-and-macros/commit/1cf19053240de01a4aa8030386be985a5b8c3955))


### Bug fixes

* read the operator sources from operator-enterprise ([#521](https://github.com/redpanda-data/docs-extensions-and-macros/issues/521)) ([64876c8](https://github.com/redpanda-data/docs-extensions-and-macros/commit/64876c85d9a84d8cc360ce7bc70fdab80fda106d))

## [5.65.0](https://github.com/redpanda-data/docs-extensions-and-macros/compare/v5.64.0...v5.65.0) (2026-11-16)


### Features

* add rpk, Connect and Bloblang value and link macros, and check-reference-values ([#458](https://github.com/redpanda-data/docs-extensions-and-macros/issues/458)) ([971723f](https://github.com/redpanda-data/docs-extensions-and-macros/commit/971723f9d174c0a8dc32f3fda24c28b0fb8ec703))
* **component-catalog:** filter Connect components by use case and link matching Solutions ([#509](https://github.com/redpanda-data/docs-extensions-and-macros/issues/509)) ([f7505fd](https://github.com/redpanda-data/docs-extensions-and-macros/commit/f7505fdd10552f4d60461f9767f0a3792b8ef7ea))


### Bug fixes

* make extracted type definitions stable across runs ([#513](https://github.com/redpanda-data/docs-extensions-and-macros/issues/513)) ([45b3e98](https://github.com/redpanda-data/docs-extensions-and-macros/commit/45b3e988c87ad9d9da8dd000572643dbb831c00c))
* read Helm chart versions from the public Helm repo index ([#508](https://github.com/redpanda-data/docs-extensions-and-macros/issues/508)) ([57b635d](https://github.com/redpanda-data/docs-extensions-and-macros/commit/57b635db81d89c431c9ad239b97d42c65d102bc7))


### Reusable workflows and CI

* move redpanda-operator doc-impact items out of the public repo ([#510](https://github.com/redpanda-data/docs-extensions-and-macros/issues/510)) ([4aa2947](https://github.com/redpanda-data/docs-extensions-and-macros/commit/4aa2947d9b2469adbbff61087a7f99e5858cf164))

## [5.64.0](https://github.com/redpanda-data/docs-extensions-and-macros/compare/v5.63.0...v5.64.0) (2026-11-12)


### Features

* **check-metadata:** report recommendation changes in the PR check ([#431](https://github.com/redpanda-data/docs-extensions-and-macros/issues/431)) ([f437aa3](https://github.com/redpanda-data/docs-extensions-and-macros/commit/f437aa33b6fdd3cda14d23e1d4103bea5d85043a))
* **enterprise-gating:** report changes to the Community Edition core limit ([#476](https://github.com/redpanda-data/docs-extensions-and-macros/issues/476)) ([9bf416a](https://github.com/redpanda-data/docs-extensions-and-macros/commit/9bf416a43e0e7212dce3e5331db19c99b364a60e))
* improve component catalog UX ([#169](https://github.com/redpanda-data/docs-extensions-and-macros/issues/169)) ([b708436](https://github.com/redpanda-data/docs-extensions-and-macros/commit/b708436b9c2b89e7877006d1e73a203806aabb9b))
* **lint-strings:** warn on unexplained code-block placeholders in connect descriptions ([#469](https://github.com/redpanda-data/docs-extensions-and-macros/issues/469)) ([5ceb125](https://github.com/redpanda-data/docs-extensions-and-macros/commit/5ceb12537322d70e35dfda1ce3a48922dfbb4ead))
* **overrides-audit:** classify rpk override prose against the raw snapshot ([#410](https://github.com/redpanda-data/docs-extensions-and-macros/issues/410)) ([ca9ba0f](https://github.com/redpanda-data/docs-extensions-and-macros/commit/ca9ba0f9952fab1757e7c3410a0f2b76a860f753))
* **overrides-audit:** locate rpk source strings and self-extract rpk with --repo ([#507](https://github.com/redpanda-data/docs-extensions-and-macros/issues/507)) ([051c82b](https://github.com/redpanda-data/docs-extensions-and-macros/commit/051c82bb2b1d6f49bbe10d6b05023f4885f695e7))
* **rpcn-docs:** read Cloud and cgo flags from the release docs asset ([#460](https://github.com/redpanda-data/docs-extensions-and-macros/issues/460)) ([5b80883](https://github.com/redpanda-data/docs-extensions-and-macros/commit/5b80883558d6b8ce63e527b014d5717975e236a9))
* **rpk-docs:** check generated descriptions for lost text and broken code spans ([#471](https://github.com/redpanda-data/docs-extensions-and-macros/issues/471)) ([45fe058](https://github.com/redpanda-data/docs-extensions-and-macros/commit/45fe058c965e8f912f05f6e4d109aa58f5186a15))
* **rpk-docs:** convert docs URLs to xrefs, with lender checkouts ([#466](https://github.com/redpanda-data/docs-extensions-and-macros/issues/466)) ([47d31f5](https://github.com/redpanda-data/docs-extensions-and-macros/commit/47d31f561076004a64ec501ce85552ba31d7f421))
* **rpk-docs:** print flag defaults and required flags ([#503](https://github.com/redpanda-data/docs-extensions-and-macros/issues/503)) ([c281f37](https://github.com/redpanda-data/docs-extensions-and-macros/commit/c281f37c959e13ec97df45e241f364aee4f14b83))


### Bug fixes

* **check-metadata:** drop noise from candidate terms ([#428](https://github.com/redpanda-data/docs-extensions-and-macros/issues/428)) ([4f3e60e](https://github.com/redpanda-data/docs-extensions-and-macros/commit/4f3e60e84e9e0c172e90e139d03cd5a6611815da))
* **convert-to-markdown:** keep formatting in table cells and put front matter first ([#416](https://github.com/redpanda-data/docs-extensions-and-macros/issues/416)) ([3543073](https://github.com/redpanda-data/docs-extensions-and-macros/commit/354307331e3072b6e26c8e676bb9b7e2a6d1693f))
* **doc-tools:** update-connect-version fetches with a client and never writes null ([#493](https://github.com/redpanda-data/docs-extensions-and-macros/issues/493)) ([37d7db6](https://github.com/redpanda-data/docs-extensions-and-macros/commit/37d7db6a7510e4de58d3354ed99136b362ca345c))
* label platform tabs in the Markdown export ([#505](https://github.com/redpanda-data/docs-extensions-and-macros/issues/505)) ([ae844df](https://github.com/redpanda-data/docs-extensions-and-macros/commit/ae844df3f0bd17859ea4e50eccfd4ba4e0efe074))
* **markdown:** put every component bar badge in the Markdown front matter ([#500](https://github.com/redpanda-data/docs-extensions-and-macros/issues/500)) ([5de2ab2](https://github.com/redpanda-data/docs-extensions-and-macros/commit/5de2ab2eee9e8d406149156af7cab063b983e9e1))
* **rpk-docs:** fix four rpk ai description formatting bugs (DOC-2686) ([#447](https://github.com/redpanda-data/docs-extensions-and-macros/issues/447)) ([0a3b863](https://github.com/redpanda-data/docs-extensions-and-macros/commit/0a3b863e2e73e2c0cc2f2694b03c29a625572fc5))

## [5.63.0](https://github.com/redpanda-data/docs-extensions-and-macros/compare/v5.62.0...v5.63.0) (2026-11-10)


### Features

* **check-sources:** version-aware symbol citations ([#433](https://github.com/redpanda-data/docs-extensions-and-macros/issues/433)) ([f067a4c](https://github.com/redpanda-data/docs-extensions-and-macros/commit/f067a4ce83c73e2c34302650cbb3deee1aedb0ee))


### Bug fixes

* **property-docs:** update redpanda-beta-tag on prerelease branches ([#501](https://github.com/redpanda-data/docs-extensions-and-macros/issues/501)) ([1f54d6c](https://github.com/redpanda-data/docs-extensions-and-macros/commit/1f54d6c3ae592e587116699d0378e66cbda5113a))


### Reusable workflows and CI

* **docs-pr-review:** pin claude-skill to [#486](https://github.com/redpanda-data/docs-extensions-and-macros/issues/486)'s merge SHA ([#495](https://github.com/redpanda-data/docs-extensions-and-macros/issues/495)) ([56964c2](https://github.com/redpanda-data/docs-extensions-and-macros/commit/56964c265add4efda545d013772ffde217e8da78))
* re-pin the docs review to d-e-m[#495](https://github.com/redpanda-data/docs-extensions-and-macros/issues/495) ([#498](https://github.com/redpanda-data/docs-extensions-and-macros/issues/498)) ([c4e0454](https://github.com/redpanda-data/docs-extensions-and-macros/commit/c4e0454df22121d81069d2d09fc89eaa8ec8daf7))

## [5.62.0](https://github.com/redpanda-data/docs-extensions-and-macros/compare/v5.61.1...v5.62.0) (2026-11-06)


### Features

* **docs-pr-review:** read the docs App credential from Secrets Manager ([#486](https://github.com/redpanda-data/docs-extensions-and-macros/issues/486)) ([a241365](https://github.com/redpanda-data/docs-extensions-and-macros/commit/a2413654b2b4d1cd4ef4768d1f4a3e17f49216d2))


### Bug fixes

* **dispatch-graph:** match fan-out senders to their listeners ([#488](https://github.com/redpanda-data/docs-extensions-and-macros/issues/488)) ([6943a13](https://github.com/redpanda-data/docs-extensions-and-macros/commit/6943a1342a6518eea20e555d3f8342978cfb3d2c))
* **doc-strings-review:** let API summaries drop articles ([#482](https://github.com/redpanda-data/docs-extensions-and-macros/issues/482)) ([997ba02](https://github.com/redpanda-data/docs-extensions-and-macros/commit/997ba02bd181116e3590ca24ed4373c444cb21e3))


### Reusable workflows and CI

* turn on the automated docs PR review ([#481](https://github.com/redpanda-data/docs-extensions-and-macros/issues/481)) ([b087de4](https://github.com/redpanda-data/docs-extensions-and-macros/commit/b087de4859b8970976b4286ca7d466adaaef347c))

## [5.61.1](https://github.com/redpanda-data/docs-extensions-and-macros/compare/v5.61.0...v5.61.1) (2026-11-06)


### Bug fixes

* **claude-skill:** retry an attempt that exits 0 with no verdict.json ([#483](https://github.com/redpanda-data/docs-extensions-and-macros/issues/483)) ([dfcab3f](https://github.com/redpanda-data/docs-extensions-and-macros/commit/dfcab3f98ab364f55fa06a0086547375e8ac279c))
* **docs-pr-review:** run lint-screenshots in a job without id-token ([#445](https://github.com/redpanda-data/docs-extensions-and-macros/issues/445)) ([5996364](https://github.com/redpanda-data/docs-extensions-and-macros/commit/59963642347f5d5586b8744c138c736484832728))

## [5.61.0](https://github.com/redpanda-data/docs-extensions-and-macros/compare/v5.60.0...v5.61.0) (2026-11-05)


### Features

* **doc-strings-review:** check published impact of changes the PR description declares ([#478](https://github.com/redpanda-data/docs-extensions-and-macros/issues/478)) ([c288a68](https://github.com/redpanda-data/docs-extensions-and-macros/commit/c288a68123fef8abad88d86f3aad78641d72714f))
* **docs-pr-review:** mirror docs-team-standards[#2998](https://github.com/redpanda-data/docs-extensions-and-macros/issues/2998): scope config, incremental re-review, approval, no SME gate ([#453](https://github.com/redpanda-data/docs-extensions-and-macros/issues/453)) ([e9dcf77](https://github.com/redpanda-data/docs-extensions-and-macros/commit/e9dcf7748be5f8895023efb03732b3a98083c02b))
* **lint-strings:** document every rule and its reason ([#465](https://github.com/redpanda-data/docs-extensions-and-macros/issues/465)) ([538c9a7](https://github.com/redpanda-data/docs-extensions-and-macros/commit/538c9a71d62068915fa557de8a018b94bed84966))
* **lint-strings:** flag Go slices printed with %v and quoted field names in connect strings ([#477](https://github.com/redpanda-data/docs-extensions-and-macros/issues/477)) ([e6855b9](https://github.com/redpanda-data/docs-extensions-and-macros/commit/e6855b92d125d435db271dc5ac43b13414f399ce))
* **lint-strings:** treat connect ShortDescription as plain text ([#464](https://github.com/redpanda-data/docs-extensions-and-macros/issues/464)) ([6ea7ae4](https://github.com/redpanda-data/docs-extensions-and-macros/commit/6ea7ae405e2927a262b7109a6fca178d2709df17))
* **rpk-docs:** use plugin flags from the command tree when present ([#448](https://github.com/redpanda-data/docs-extensions-and-macros/issues/448)) ([11cc2d2](https://github.com/redpanda-data/docs-extensions-and-macros/commit/11cc2d2a97692c2440a9440efb3acd6196ac1630))


### Bug fixes

* **connect-docs-diff:** ignore partials that change only in comment lines ([#457](https://github.com/redpanda-data/docs-extensions-and-macros/issues/457)) ([260cf3a](https://github.com/redpanda-data/docs-extensions-and-macros/commit/260cf3a4b155e8d7bcbba568fd8503969641affc))
* **lint-strings:** document the two connect literal rules ([#484](https://github.com/redpanda-data/docs-extensions-and-macros/issues/484)) ([4db92e0](https://github.com/redpanda-data/docs-extensions-and-macros/commit/4db92e09b0079b1922e318ed946b57723610e8e5))
* **lint-strings:** report only findings on changed lines in diff mode ([#470](https://github.com/redpanda-data/docs-extensions-and-macros/issues/470)) ([071b13a](https://github.com/redpanda-data/docs-extensions-and-macros/commit/071b13a4540319776e965b61aa553cabe44bf33a))
* **rpk-docs:** rendering and What's new fixes from the v26.3.1-rc2 regen ([#459](https://github.com/redpanda-data/docs-extensions-and-macros/issues/459)) ([892c023](https://github.com/redpanda-data/docs-extensions-and-macros/commit/892c023b7e67b98de8bce40b4c2e2c45499a6961))

## [5.60.0](https://github.com/redpanda-data/docs-extensions-and-macros/compare/v5.59.1...v5.60.0) (2026-11-02)


### Features

* **check-metadata:** report taxonomy suggestions in the PR check ([#429](https://github.com/redpanda-data/docs-extensions-and-macros/issues/429)) ([809b7a9](https://github.com/redpanda-data/docs-extensions-and-macros/commit/809b7a979b6353c34ecd9942846ecd45d8c006a2))
* **check-sources:** verify // source: comments against the cited GitHub lines ([#419](https://github.com/redpanda-data/docs-extensions-and-macros/issues/419)) ([67222c2](https://github.com/redpanda-data/docs-extensions-and-macros/commit/67222c2545f923a34e1aef15f9879027659ce350))
* **connect-docs-check:** advisory check of external links a PR adds ([#440](https://github.com/redpanda-data/docs-extensions-and-macros/issues/440)) ([35c5b06](https://github.com/redpanda-data/docs-extensions-and-macros/commit/35c5b06672a5fb8ecb018db0d7f7815fceeed8fe))
* **metrics:** make the metrics generator runnable from CI ([#411](https://github.com/redpanda-data/docs-extensions-and-macros/issues/411)) ([c202111](https://github.com/redpanda-data/docs-extensions-and-macros/commit/c2021113db56b1da8b9632b7abca112d6e2ec15d))
* **vendor:** ship the DTS Vale style and page templates ([#438](https://github.com/redpanda-data/docs-extensions-and-macros/issues/438)) ([19736b2](https://github.com/redpanda-data/docs-extensions-and-macros/commit/19736b2f180d91fde5817efa640f87ab0d772504))
* **xref-index:** publish a page and anchor index for editor tooling ([#437](https://github.com/redpanda-data/docs-extensions-and-macros/issues/437)) ([3f68725](https://github.com/redpanda-data/docs-extensions-and-macros/commit/3f687259d9137c41f0ff24fb14fc996032f38536))


### Bug fixes

* **dispatch-graph:** leave disabled senders out of the sender checks ([#439](https://github.com/redpanda-data/docs-extensions-and-macros/issues/439)) ([258194d](https://github.com/redpanda-data/docs-extensions-and-macros/commit/258194ddf5e0f1061a5677894042e6a9f8bb4bc6))
* **enterprise-features:** read the property from dotted broker config keys ([#444](https://github.com/redpanda-data/docs-extensions-and-macros/issues/444)) ([a649329](https://github.com/redpanda-data/docs-extensions-and-macros/commit/a649329782826a2f94a8943b41de1322cb5c174f))
* **property-docs:** restore only properties the old tag marked deprecated ([#449](https://github.com/redpanda-data/docs-extensions-and-macros/issues/449)) ([b2a9d44](https://github.com/redpanda-data/docs-extensions-and-macros/commit/b2a9d443580f519898dad7775d7e00ed734a9f1c))
* **rpcn-docs:** flag a What's new entry that has nothing to list ([#456](https://github.com/redpanda-data/docs-extensions-and-macros/issues/456)) ([a7572d9](https://github.com/redpanda-data/docs-extensions-and-macros/commit/a7572d9ef45a63038224ebe2a4484b2d3287abaa))


### Reusable workflows and CI

* **doc-strings-review:** load user settings only, not the caller repo's ([#441](https://github.com/redpanda-data/docs-extensions-and-macros/issues/441)) ([e455b9d](https://github.com/redpanda-data/docs-extensions-and-macros/commit/e455b9d6a0cf2cf83f6d0db92bc664f2975df5db))
* **publish-to-npm:** dispatch only after npm serves the version ([#452](https://github.com/redpanda-data/docs-extensions-and-macros/issues/452)) ([6a1f73a](https://github.com/redpanda-data/docs-extensions-and-macros/commit/6a1f73a93419ac93b2e5aa55c05434ca7160d552))
* **test:** run the suites when only evals/ changes (DOC-2682) ([#432](https://github.com/redpanda-data/docs-extensions-and-macros/issues/432)) ([826f732](https://github.com/redpanda-data/docs-extensions-and-macros/commit/826f7326e1ecf6fe7f286a9a94518888a67ad380))

## [5.59.1](https://github.com/redpanda-data/docs-extensions-and-macros/compare/v5.59.0...v5.59.1) (2026-10-30)


### Bug fixes

* **doc-strings-review:** stop telling connect authors to commit regenerated docs ([#467](https://github.com/redpanda-data/docs-extensions-and-macros/issues/467)) ([0f1fb05](https://github.com/redpanda-data/docs-extensions-and-macros/commit/0f1fb050ba21ca7134cdc6596036e26a777c02bb))

## [5.59.0](https://github.com/redpanda-data/docs-extensions-and-macros/compare/v5.58.0...v5.59.0) (2026-10-29)


### Features

* **lint-strings:** route rpk ai to the rpk surface and warn on long sentences ([#461](https://github.com/redpanda-data/docs-extensions-and-macros/issues/461)) ([2583d4c](https://github.com/redpanda-data/docs-extensions-and-macros/commit/2583d4cf69205ea3d0bc8be973772fef7fcfb1d1))

## [5.58.0](https://github.com/redpanda-data/docs-extensions-and-macros/compare/v5.57.0...v5.58.0) (2026-10-28)


### Features

* **doc-strings-review:** let a caller turn committable suggestions off ([#388](https://github.com/redpanda-data/docs-extensions-and-macros/issues/388)) ([23d31bb](https://github.com/redpanda-data/docs-extensions-and-macros/commit/23d31bb782ad7a23fd903e34e78dcfdf242b5e58))
* **prop:** add propval macro and migrate-property-values report ([#434](https://github.com/redpanda-data/docs-extensions-and-macros/issues/434)) ([47cb0c9](https://github.com/redpanda-data/docs-extensions-and-macros/commit/47cb0c97fc05003e2aa1582b26350b2422bf7bf8))


### Bug fixes

* **rpcn-docs:** don't report a newly stated default as a default change ([#395](https://github.com/redpanda-data/docs-extensions-and-macros/issues/395)) ([d344d84](https://github.com/redpanda-data/docs-extensions-and-macros/commit/d344d8424c44722bd44c331da4065fd496dad956))


### Reusable workflows and CI

* **property-corpus-drift:** open a refresh PR instead of filing an issue ([#443](https://github.com/redpanda-data/docs-extensions-and-macros/issues/443)) ([7de15b4](https://github.com/redpanda-data/docs-extensions-and-macros/commit/7de15b4c68888661838e4625e06a0c6bb5176c76))

## [5.57.0](https://github.com/redpanda-data/docs-extensions-and-macros/compare/v5.56.1...v5.57.0) (2026-10-28)


### Features

* **claude-skill:** make pr_number optional for headless callers ([#420](https://github.com/redpanda-data/docs-extensions-and-macros/issues/420)) ([2e090c9](https://github.com/redpanda-data/docs-extensions-and-macros/commit/2e090c94934f1a1d989f058531219c61f065c4b4))
* **release-notes:** link known configuration properties as prop: macros ([#398](https://github.com/redpanda-data/docs-extensions-and-macros/issues/398)) ([9098d84](https://github.com/redpanda-data/docs-extensions-and-macros/commit/9098d84b598dc60b841983e55f6097f77249f091))
* **release-notes:** list each area once per category, with entries as bullets ([#421](https://github.com/redpanda-data/docs-extensions-and-macros/issues/421)) ([2ef7f1f](https://github.com/redpanda-data/docs-extensions-and-macros/commit/2ef7f1ff00b7f6a1ae47d2e86d670a664d4a7c62))


### Bug fixes

* **docs-review:** pin claude-skill to [#303](https://github.com/redpanda-data/docs-extensions-and-macros/issues/303)'s merge SHA and post the status after a failed upsert ([#418](https://github.com/redpanda-data/docs-extensions-and-macros/issues/418)) ([0fac2b8](https://github.com/redpanda-data/docs-extensions-and-macros/commit/0fac2b82207dd97787654a990cd6baf95b2bfcbe))

## [5.56.1](https://github.com/redpanda-data/docs-extensions-and-macros/compare/v5.56.0...v5.56.1) (2026-10-27)


### Bug fixes

* **doc-impact:** dispatch each gating finding once and keep merged tickets honest ([#427](https://github.com/redpanda-data/docs-extensions-and-macros/issues/427)) ([3c3f8e6](https://github.com/redpanda-data/docs-extensions-and-macros/commit/3c3f8e625004e4e30c7072e5c7f3131629e13325))
* **doc-strings-review:** review only the lines a PR changed ([#399](https://github.com/redpanda-data/docs-extensions-and-macros/issues/399)) ([ff12dca](https://github.com/redpanda-data/docs-extensions-and-macros/commit/ff12dca4c8bab0e18562356e55e286e549d44edc))

## [5.56.0](https://github.com/redpanda-data/docs-extensions-and-macros/compare/v5.55.0...v5.56.0) (2026-10-26)


### Features

* add check-dispatch-graph for the repository_dispatch graph ([#409](https://github.com/redpanda-data/docs-extensions-and-macros/issues/409)) ([69ca241](https://github.com/redpanda-data/docs-extensions-and-macros/commit/69ca2410b3d62dfcbc8f2e09de9cf14c7efd1e5a))
* add page-introduced-in to the Markdown front matter ([#394](https://github.com/redpanda-data/docs-extensions-and-macros/issues/394)) ([3aa480a](https://github.com/redpanda-data/docs-extensions-and-macros/commit/3aa480a620f01f04ca2f5d7b8e958c95c127e95f))
* **doc-strings-review:** file doc-impact for enterprise gating changes ([#382](https://github.com/redpanda-data/docs-extensions-and-macros/issues/382)) ([6480a4e](https://github.com/redpanda-data/docs-extensions-and-macros/commit/6480a4e4d350c84d46f6fceb5826139d7ca249c3))
* **docs-pr-review:** report doc-tools check-metadata in the review ([#425](https://github.com/redpanda-data/docs-extensions-and-macros/issues/425)) ([9a0b5d4](https://github.com/redpanda-data/docs-extensions-and-macros/commit/9a0b5d4a3ddfcf32b1a5f8bb9e62caa93f08f433))
* **docs-review:** host the DOC-2496 docs-pr-review pipeline ([#303](https://github.com/redpanda-data/docs-extensions-and-macros/issues/303)) ([681c7a5](https://github.com/redpanda-data/docs-extensions-and-macros/commit/681c7a5774f3dd72733ca1f6f4bbdb8633f548a5))
* **lint-strings:** check env-cloud conditionals in connect spec strings ([#381](https://github.com/redpanda-data/docs-extensions-and-macros/issues/381)) ([c59938b](https://github.com/redpanda-data/docs-extensions-and-macros/commit/c59938bb64cd009c015ae08b19647c38ea963d17))
* record generated-content provenance in the Markdown twins ([#397](https://github.com/redpanda-data/docs-extensions-and-macros/issues/397)) ([55c3e87](https://github.com/redpanda-data/docs-extensions-and-macros/commit/55c3e87aa5dc3edb007ea2e4c393df7d689519d0))
* **sitemap-md:** use page titles and descriptions in Markdown sitemaps ([#403](https://github.com/redpanda-data/docs-extensions-and-macros/issues/403)) ([24c8bfc](https://github.com/redpanda-data/docs-extensions-and-macros/commit/24c8bfcf687ff78d1513fb86e043ebeaf08d4419))
* **taxonomy:** load the docs taxonomy, check page metadata, and emit taxonomy facets ([#423](https://github.com/redpanda-data/docs-extensions-and-macros/issues/423)) ([81ec5e5](https://github.com/redpanda-data/docs-extensions-and-macros/commit/81ec5e5392ffdf27fd1870f99280a08918756340))


### Bug fixes

* convert commented-out Helm value docs to AsciiDoc and keep straight quotes ([#407](https://github.com/redpanda-data/docs-extensions-and-macros/issues/407)) ([2b678fc](https://github.com/redpanda-data/docs-extensions-and-macros/commit/2b678fc862fb81b25bbb478c0a274bba172d60ef))
* **crd-spec:** convert docs URLs to xrefs against the docs checkout ([#414](https://github.com/redpanda-data/docs-extensions-and-macros/issues/414)) ([4457537](https://github.com/redpanda-data/docs-extensions-and-macros/commit/44575375b8d33d1d666cf70f3aafe59e0b0522cd))
* **doc-strings-review:** keep the review's file tools inside the workspace ([#389](https://github.com/redpanda-data/docs-extensions-and-macros/issues/389)) ([0db9792](https://github.com/redpanda-data/docs-extensions-and-macros/commit/0db9792f1f8c0e3746aba45514806a1b1ea3978f))
* **doc-strings-review:** read the staged standards before the first suggestion ([#415](https://github.com/redpanda-data/docs-extensions-and-macros/issues/415)) ([0b67e1f](https://github.com/redpanda-data/docs-extensions-and-macros/commit/0b67e1fd343fed65b8cca13be61042886b50b63a))
* **doc-strings-review:** skip strings a human reviewer wrote ([#396](https://github.com/redpanda-data/docs-extensions-and-macros/issues/396)) ([2e3844f](https://github.com/redpanda-data/docs-extensions-and-macros/commit/2e3844f4e74a929dca893124d150787538917e4c))
* keep every changed default literal and escape pipes in What's new descriptions ([#391](https://github.com/redpanda-data/docs-extensions-and-macros/issues/391)) ([212af80](https://github.com/redpanda-data/docs-extensions-and-macros/commit/212af80d9bf1f4c9c469fcd6ec83da9a96492280))
* **lint-strings:** read docs.Field declarations on the connect surface ([#417](https://github.com/redpanda-data/docs-extensions-and-macros/issues/417)) ([3294fe5](https://github.com/redpanda-data/docs-extensions-and-macros/commit/3294fe582841c5b878b5d93cc47c66f3dc082c2a))
* **lint-strings:** reject whitespace inside a conditional directive's brackets ([#404](https://github.com/redpanda-data/docs-extensions-and-macros/issues/404)) ([be365fa](https://github.com/redpanda-data/docs-extensions-and-macros/commit/be365faaa9d6084166e86f038aa95eee606c59e1))
* **lint-strings:** steer CRD field comments to a verb-led opener ([#405](https://github.com/redpanda-data/docs-extensions-and-macros/issues/405)) ([f3f026a](https://github.com/redpanda-data/docs-extensions-and-macros/commit/f3f026a7f8f0e47d574870b29eab73841ed71a51))
* **llms:** keep &lt;placeholders&gt; in page descriptions ([#402](https://github.com/redpanda-data/docs-extensions-and-macros/issues/402)) ([80198d6](https://github.com/redpanda-data/docs-extensions-and-macros/commit/80198d680c9082ffbd2340fe7f8091f99a2abc73))
* **property-docs:** render each include once when the input was already generated ([#406](https://github.com/redpanda-data/docs-extensions-and-macros/issues/406)) ([97e67b3](https://github.com/redpanda-data/docs-extensions-and-macros/commit/97e67b30dc47c597f3fbc1700734f4625f1015a8))
* **rpcn-docs:** keep sentences with dotted names whole in What's new summaries ([#400](https://github.com/redpanda-data/docs-extensions-and-macros/issues/400)) ([a3a061f](https://github.com/redpanda-data/docs-extensions-and-macros/commit/a3a061f526756a634a1df824ac52e4b2ac887b71))


### Reusable workflows and CI

* **rp-util-schema:** skip patch RCs the docs never read ([#393](https://github.com/redpanda-data/docs-extensions-and-macros/issues/393)) ([ac20687](https://github.com/redpanda-data/docs-extensions-and-macros/commit/ac2068786c163e491937852a1347d453ac258dc2))

## [5.55.0](https://github.com/redpanda-data/docs-extensions-and-macros/compare/v5.54.0...v5.55.0) (2026-10-19)


### Features

* **aggregate-terms:** link every component to one site glossary page ([#370](https://github.com/redpanda-data/docs-extensions-and-macros/issues/370)) ([d2911a4](https://github.com/redpanda-data/docs-extensions-and-macros/commit/d2911a43e3a82abb3a798a775d4a881fe0d9c215))
* **doc-strings-review:** save the docs MCP answers each review saw ([#364](https://github.com/redpanda-data/docs-extensions-and-macros/issues/364)) ([f54e74a](https://github.com/redpanda-data/docs-extensions-and-macros/commit/f54e74a719f8060f78dabc30592b55c28c43b139))
* **macros:** add iceberg-explorer block ([#219](https://github.com/redpanda-data/docs-extensions-and-macros/issues/219)) ([2ec0b0a](https://github.com/redpanda-data/docs-extensions-and-macros/commit/2ec0b0ad974a4b8bf7ecfbd8f170d8d170b8a3c2))
* **release-notes:** cluster release-note entries by area ([#359](https://github.com/redpanda-data/docs-extensions-and-macros/issues/359)) ([d0b3f4a](https://github.com/redpanda-data/docs-extensions-and-macros/commit/d0b3f4a423f9f0f49099570fdbaa19329d736896))
* **rpcn-docs:** add the connector data from the Connect docs asset ([#371](https://github.com/redpanda-data/docs-extensions-and-macros/issues/371)) ([b4908ce](https://github.com/redpanda-data/docs-extensions-and-macros/commit/b4908ce6e979d0a16a024ca58dee65220064dd54))
* **rpcn-docs:** date Connect pages by the release that changed their reference ([#375](https://github.com/redpanda-data/docs-extensions-and-macros/issues/375)) ([6698930](https://github.com/redpanda-data/docs-extensions-and-macros/commit/66989303ac3b664a141caf5cdc17b70f4947a034))


### Bug fixes

* attach Helm doc comments to the commented-out key that follows them ([#372](https://github.com/redpanda-data/docs-extensions-and-macros/issues/372)) ([1194b2f](https://github.com/redpanda-data/docs-extensions-and-macros/commit/1194b2fa7ed44f178a5e88c0a9495d8d222d9fbd))
* deploy the docs preview without running a site build ([#383](https://github.com/redpanda-data/docs-extensions-and-macros/issues/383)) ([613628d](https://github.com/redpanda-data/docs-extensions-and-macros/commit/613628d48614c327514252dd47cec88176a6eb03))
* **doc-strings-review:** diff a merge checkout against its first parent ([#360](https://github.com/redpanda-data/docs-extensions-and-macros/issues/360)) ([3e884eb](https://github.com/redpanda-data/docs-extensions-and-macros/commit/3e884eb9b45f0eff59f76b5d56d0f356c1f60085))
* honor descriptionScope cloud in rpk docs ([#374](https://github.com/redpanda-data/docs-extensions-and-macros/issues/374)) ([4312390](https://github.com/redpanda-data/docs-extensions-and-macros/commit/4312390307742bc8793f926f3cb62e5980f070e3))
* map unversioned operator branches to docs main in crd-spec ([#378](https://github.com/redpanda-data/docs-extensions-and-macros/issues/378)) ([2fae67a](https://github.com/redpanda-data/docs-extensions-and-macros/commit/2fae67acf95ffcd958c6aef4e5e7819d89f7982f))
* pin operator and Helm chart versions to each docs version's release line ([#373](https://github.com/redpanda-data/docs-extensions-and-macros/issues/373)) ([227e928](https://github.com/redpanda-data/docs-extensions-and-macros/commit/227e92867048e43cb87accd9a244329244e77f2e))
* render changed defaults in What's new as inline code ([#376](https://github.com/redpanda-data/docs-extensions-and-macros/issues/376)) ([6e379ad](https://github.com/redpanda-data/docs-extensions-and-macros/commit/6e379ad378f61c710f9c29bde8eaf15054f78135))
* **rpcn-docs:** stop defaulting to docs-data/overrides.json ([#380](https://github.com/redpanda-data/docs-extensions-and-macros/issues/380)) ([b0a3f39](https://github.com/redpanda-data/docs-extensions-and-macros/commit/b0a3f39255189b4002a84c92d89f96a2c4d6065c))
* **rpcn-docs:** use field short descriptions in whats-new tables ([#362](https://github.com/redpanda-data/docs-extensions-and-macros/issues/362)) ([b091d28](https://github.com/redpanda-data/docs-extensions-and-macros/commit/b091d286473f53769825a5f94e5083972f384804))

## [5.54.0](https://github.com/redpanda-data/docs-extensions-and-macros/compare/v5.53.0...v5.54.0) (2026-10-09)


### Features

* **connect-docs:** check the Connect docs build from connect PRs ([#361](https://github.com/redpanda-data/docs-extensions-and-macros/issues/361)) ([8ea62d7](https://github.com/redpanda-data/docs-extensions-and-macros/commit/8ea62d7287c87cd3e3b167cd8ffebd6f6f617f28))
* **rpcn-docs:** download the Connect docs asset with the GitHub token when there is one ([#368](https://github.com/redpanda-data/docs-extensions-and-macros/issues/368)) ([fd0b193](https://github.com/redpanda-data/docs-extensions-and-macros/commit/fd0b19342ae3cc77b4f2d9e08b28a64be5bca616))
* **rpcn-docs:** source connect reference docs from the release asset ([#358](https://github.com/redpanda-data/docs-extensions-and-macros/issues/358)) ([88e21d8](https://github.com/redpanda-data/docs-extensions-and-macros/commit/88e21d819e2b0842b585238e75adee67c9fe3b55))


### Bug fixes

* **connect-docs:** count generated files that replace committed copies as used ([#367](https://github.com/redpanda-data/docs-extensions-and-macros/issues/367)) ([c1d254a](https://github.com/redpanda-data/docs-extensions-and-macros/commit/c1d254a9743200cab95f9d92eb42fa52116f51bb))
* **url-to-xref:** drop the new-window caret from converted link text ([#365](https://github.com/redpanda-data/docs-extensions-and-macros/issues/365)) ([cc5fa01](https://github.com/redpanda-data/docs-extensions-and-macros/commit/cc5fa01ed7b66dce2eec02a90836c21e52c40334))

## [5.53.0](https://github.com/redpanda-data/docs-extensions-and-macros/compare/v5.52.0...v5.53.0) (2026-10-05)


### Features

* **release-notes:** add doc-tools generate redpanda-release-notes command (DOC-2468) ([#337](https://github.com/redpanda-data/docs-extensions-and-macros/issues/337)) ([0a88545](https://github.com/redpanda-data/docs-extensions-and-macros/commit/0a885450afd68e4faf7efab3333ba1892d58f684))

## [5.52.0](https://github.com/redpanda-data/docs-extensions-and-macros/compare/v5.51.2...v5.52.0) (2026-10-05)


### Features

* **lint-strings:** cover connect's published strings end to end ([#353](https://github.com/redpanda-data/docs-extensions-and-macros/issues/353)) ([7d5e61d](https://github.com/redpanda-data/docs-extensions-and-macros/commit/7d5e61d217460c2f6506855462c4905c947e2f6b))
* **rpcn-docs:** source connector reference partials from the connect repo ([#345](https://github.com/redpanda-data/docs-extensions-and-macros/issues/345)) ([ecb1fd6](https://github.com/redpanda-data/docs-extensions-and-macros/commit/ecb1fd6868bf98064f7f88a0a52bce98f0c7433a))


### Bug fixes

* **rpk-docs:** sentence-case section titles ([#352](https://github.com/redpanda-data/docs-extensions-and-macros/issues/352)) ([fb41744](https://github.com/redpanda-data/docs-extensions-and-macros/commit/fb4174472949309d903855d7203a1dcc31c51d9b))


### Reusable workflows and CI

* **doc-strings-review:** send the PR's base and default branch with doc-impact ([#346](https://github.com/redpanda-data/docs-extensions-and-macros/issues/346)) ([31f0fd5](https://github.com/redpanda-data/docs-extensions-and-macros/commit/31f0fd5c0447998d5f8b744aa1d73d05aa12b4a5))

## [5.51.2](https://github.com/redpanda-data/docs-extensions-and-macros/compare/v5.51.1...v5.51.2) (2026-10-05)


### Bug fixes

* **rpk-docs:** keep SSO upper case in section titles ([#351](https://github.com/redpanda-data/docs-extensions-and-macros/issues/351)) ([48f6642](https://github.com/redpanda-data/docs-extensions-and-macros/commit/48f66422d96e5686a69134ce944e6a048555a06a))

## [5.51.1](https://github.com/redpanda-data/docs-extensions-and-macros/compare/v5.51.0...v5.51.1) (2026-10-05)


### Bug fixes

* **rpk-docs:** handle asPartial subtrees in What's new and subcommand tables ([#349](https://github.com/redpanda-data/docs-extensions-and-macros/issues/349)) ([fbd9c62](https://github.com/redpanda-data/docs-extensions-and-macros/commit/fbd9c6221b851025eb35639b85b22b35254eb758))


### Reusable workflows and CI

* release with release-please ([#348](https://github.com/redpanda-data/docs-extensions-and-macros/issues/348)) ([edff958](https://github.com/redpanda-data/docs-extensions-and-macros/commit/edff95877e68bf9fe9e16b808a0af5c225a0a06d))
