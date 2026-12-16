# Changelog

All notable changes to this project are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

This project follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html)
and [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/).

## [9.3.0](https://github.com/Raidiant-io/notifai/compare/protocol-v9.2.0...protocol-v9.3.0) (2026-12-16)


### Features

* **cli:** name the computer so the service lists it once ([c086ff6](https://github.com/Raidiant-io/notifai/commit/c086ff6440972c629d94cbeed38ee7e4f9336bdb))
* **cli:** turn notifications off per device ([d72e0d4](https://github.com/Raidiant-io/notifai/commit/d72e0d4da948cd2d59d7fb305debb8252429df13))
* **protocol:** add a silent request_reads push and read_sync capability ([04fe92b](https://github.com/Raidiant-io/notifai/commit/04fe92b5f9f05cc0055a579aa1242ddfb96addcf))
* **protocol:** add machine setup issue snapshots and companion views ([4e378bd](https://github.com/Raidiant-io/notifai/commit/4e378bda8f638ee5874a614e22f08e3f8e2be272))
* **protocol:** answer versions say when the agent's computer has a reply ([a2d8a1d](https://github.com/Raidiant-io/notifai/commit/a2d8a1da7df4121252ad77b8e18b6dda43b48b0f))
* **protocol:** describe Android notification choice buttons by app build ([124fd62](https://github.com/Raidiant-io/notifai/commit/124fd624f8d80147620daad0debe197452368052))
* **protocol:** optional title and detail on each reply question ([9fe33d2](https://github.com/Raidiant-io/notifai/commit/9fe33d293ca4c7ef4972f43bf9f368bdc6edf6d5))
* **questions:** preserve option previews on companion choices ([f64dce4](https://github.com/Raidiant-io/notifai/commit/f64dce477861e9e5ff158d7efde140e6754b3748))
* retrieve photos attached to session notes ([d6ad3e3](https://github.com/Raidiant-io/notifai/commit/d6ad3e3e4072aae36083bf87a69a4d52919d6f3d))
* send video clips and paired image comparisons ([de84b07](https://github.com/Raidiant-io/notifai/commit/de84b07eb9f01f55e940d8b3a0c84caec6162e99))
* size a question form's push by the Project's real name and avatar ([d013781](https://github.com/Raidiant-io/notifai/commit/d013781a23d7e226d2c618e06c7d0dfcec4b1069))


### Bug Fixes

* **cli:** say how a retired question ended, and stop calling the conversation a terminal ([6b17d5c](https://github.com/Raidiant-io/notifai/commit/6b17d5cdcbff8ef1824414261510368ff515b835))
* **protocol:** flag question details only when a push leaves them out ([ab98bd5](https://github.com/Raidiant-io/notifai/commit/ab98bd532db2d80450e176e24a7f38793a6d489f))
* **protocol:** include option previews in question output types ([174a036](https://github.com/Raidiant-io/notifai/commit/174a0360cc5675c67c4dbe97f86db784c085b8cc))
* **protocol:** preserve compatibility across optional previews ([c72c55c](https://github.com/Raidiant-io/notifai/commit/c72c55c6ae078c623666496f379404eb2fba1dc4))
* **protocol:** reconcile response validation with current main ([001c04b](https://github.com/Raidiant-io/notifai/commit/001c04bd396484421001273994ef68f03a1a1e3e))
* **protocol:** validate access and changes response boundaries ([a4def7d](https://github.com/Raidiant-io/notifai/commit/a4def7d574601c5bf7a172f84ec9dfcf97d9817f))
* **protocol:** validate Account preference responses ([3ac8102](https://github.com/Raidiant-io/notifai/commit/3ac810279c52ec33d70243aefee79956f203b414))
* **protocol:** validate companion send confirmations ([f9159b3](https://github.com/Raidiant-io/notifai/commit/f9159b30891dd82d3bcac6a37d270ebefddd3469))
* **protocol:** validate feature discovery responses ([faaafd3](https://github.com/Raidiant-io/notifai/commit/faaafd301a56ecef9ffde47f96986e0b6625effb))
* **protocol:** validate machine and device resource responses ([064ce15](https://github.com/Raidiant-io/notifai/commit/064ce1595d35156860a6d2690c9a5ed0e9a08ab8))
* **protocol:** validate Project resource responses ([25dadaf](https://github.com/Raidiant-io/notifai/commit/25dadafeda653bfc2de08b24b06c8a159fbad146))
* **protocol:** validate registration and media upload responses ([c3b13db](https://github.com/Raidiant-io/notifai/commit/c3b13db9d02b95b9ff336ec03887442798cfc93b))
* **protocol:** validate registration and media upload responses ([64cb0c6](https://github.com/Raidiant-io/notifai/commit/64cb0c6c716146dade087d2f1f92fff0c90ffc92))
* **protocol:** validate registration version responses ([b720347](https://github.com/Raidiant-io/notifai/commit/b720347b16cee63838fc4ff4994e6b0bfd41bd19))
* **protocol:** validate retained content responses ([26e832b](https://github.com/Raidiant-io/notifai/commit/26e832b16f70051c99003e363a8636950954f90f))
* **protocol:** validate retained feed content deeply ([48641a3](https://github.com/Raidiant-io/notifai/commit/48641a3d8d6962fe85b5914423391c7df6633619))
* **protocol:** validate sound resource responses ([5f9e9af](https://github.com/Raidiant-io/notifai/commit/5f9e9af18bf338d1c7227cba7221b72e1ac4996b))

## [9.2.0](https://github.com/Raidiant-io/notifai/compare/protocol-v9.1.2...protocol-v9.2.0) (2026-10-26)

### Features

* Share the guided setup definitions and the setup notification check.
* Let a waiting computer approval be extended, and keep approval codes open for thirty minutes.

### Documentation

* Say push envelopes can carry the full Body.

## [9.1.2](https://github.com/Raidiant-io/notifai/compare/protocol-v9.1.1...protocol-v9.1.2) (2026-10-24)

## [9.1.1](https://github.com/Raidiant-io/notifai/compare/protocol-v9.1.0...protocol-v9.1.1) (2026-10-23)

## [9.1.0](https://github.com/Raidiant-io/notifai/compare/protocol-v9.0.0...protocol-v9.1.0) (2026-10-23)


### Features

* **protocol:** expose detected session harness metadata ([#421](https://github.com/Raidiant-io/notifai/issues/421)) ([5067ae2](https://github.com/Raidiant-io/notifai/commit/5067ae287f7240d6b5665451efb309a09b61a474))


### Bug Fixes

* **cli:** preserve sessions through unconfirmed stops ([#423](https://github.com/Raidiant-io/notifai/issues/423)) ([d1f462e](https://github.com/Raidiant-io/notifai/commit/d1f462e7905483a1ae2de94f8459d99a7e832dd4))

## [9.0.0](https://github.com/Raidiant-io/notifai/compare/protocol-v8.5.0...protocol-v9.0.0) (2026-10-22)


### Features

* full content in the push, described choices and dismissed history ([#382](https://github.com/Raidiant-io/notifai/issues/382)) ([515e1d2](https://github.com/Raidiant-io/notifai/commit/515e1d22241cad352bb521ee5d0663254de33e01))


### Bug Fixes

* **cli:** reject unresolvable Body image references ([#381](https://github.com/Raidiant-io/notifai/issues/381)) ([7449223](https://github.com/Raidiant-io/notifai/commit/74492231287cbdffb7a572cca854244f4def1f69))


### Reverts

* unreleased 14.0.0 release metadata, and release the protocol as 9.0.0 ([#397](https://github.com/Raidiant-io/notifai/issues/397)) ([2e03c9b](https://github.com/Raidiant-io/notifai/commit/2e03c9bd355c6724e5818a6e629a2068645e4657))

## [9.0.0-beta.1](https://github.com/Raidiant-io/notifai/compare/protocol-v8.5.0...protocol-v9.0.0-beta.1) (2026-10-22)

### Breaking changes

* Remove the obsolete `CLOSED_CHOICE_BANNER_AFFORDANCE` export. Content responses now include their accepted questions.

### Features

* Add choice descriptions, full-content batch and delivery-content contracts, and bounded push content with fetchable detail.
* Carry dismissed-question history and additional Agent Session context without changing existing delivery routes.

## [8.5.0](https://github.com/Raidiant-io/notifai/compare/protocol-v8.4.0...protocol-v8.5.0) (2026-10-21)


### Features

* **cli:** continue under a fork that has not notified where the service creates it ([#357](https://github.com/Raidiant-io/notifai/issues/357)) ([ee22743](https://github.com/Raidiant-io/notifai/commit/ee22743e6aec26a67a88dd198c9cdb43840f4540))
* **cli:** expire a closed session's questions and drop unread answers ([#328](https://github.com/Raidiant-io/notifai/issues/328)) ([becb99f](https://github.com/Raidiant-io/notifai/commit/becb99fbe2138ad2c5d97a3f273e6f0f61502b13))
* **cli:** native session child per Agent Session and one shared hub (B3) ([#334](https://github.com/Raidiant-io/notifai/issues/334)) ([98cfbf6](https://github.com/Raidiant-io/notifai/commit/98cfbf673a737767499c75a5178716cd5e3e13fa))
* **protocol:** add stopped sessions, continued ends and question dismiss ([#349](https://github.com/Raidiant-io/notifai/issues/349)) ([13e4d50](https://github.com/Raidiant-io/notifai/commit/13e4d506ffe819c94583ddcb463e04be1e892b6f))

## [8.4.0](https://github.com/Raidiant-io/notifai/compare/protocol-v8.3.3...protocol-v8.4.0) (2026-10-18)


### Features

* **protocol:** expose account read state and reconciliation ([26db25e](https://github.com/Raidiant-io/notifai/commit/26db25e1986e9c3dadbff681ff62d677fd806c8f))

## [8.3.3](https://github.com/Raidiant-io/notifai/compare/protocol-v8.3.2...protocol-v8.3.3) (2026-10-15)

## [8.3.2](https://github.com/Raidiant-io/notifai/compare/protocol-v8.3.1...protocol-v8.3.2) (2026-10-13)

## [8.3.1](https://github.com/Raidiant-io/notifai/compare/protocol-v8.3.0...protocol-v8.3.1) (2026-10-12)

## [8.3.0](https://github.com/Raidiant-io/notifai/compare/protocol-v8.2.2...protocol-v8.3.0) (2026-10-12)


### Features

* **protocol:** add desktop platforms, the stream provider and the changes feed ([#281](https://github.com/Raidiant-io/notifai/issues/281)) ([4b2bf51](https://github.com/Raidiant-io/notifai/commit/4b2bf51ecf5c120e5fa12141736f0df649f9fea5))
* **sounds:** add a bundled Update tone ([#289](https://github.com/Raidiant-io/notifai/issues/289)) ([31a7e5d](https://github.com/Raidiant-io/notifai/commit/31a7e5d103b318d7b8b10d1d29bd8c7964172dfe))

## [8.2.2](https://github.com/Raidiant-io/notifai/compare/protocol-v8.2.1...protocol-v8.2.2) (2026-10-08)

## [8.2.1](https://github.com/Raidiant-io/notifai/compare/protocol-v8.2.0...protocol-v8.2.1) (2026-10-04)

## [8.2.0](https://github.com/Raidiant-io/notifai/compare/protocol-v8.1.5...protocol-v8.2.0) (2026-10-04)


### Features

* **cli:** synchronize linked Codex questions and app answers ([#243](https://github.com/Raidiant-io/notifai/issues/243)) ([182f2cc](https://github.com/Raidiant-io/notifai/commit/182f2ccd5477741750db7ee90c02680f741dc255))
* **onboarding:** approve computers through QR-first setup ([#242](https://github.com/Raidiant-io/notifai/issues/242)) ([6e80bab](https://github.com/Raidiant-io/notifai/commit/6e80bab2d8c930ea49d123085d275a6d6f691188))

## [8.1.5](https://github.com/Raidiant-io/notifai/compare/protocol-v8.1.4...protocol-v8.1.5) (2026-10-01)

## [8.1.4](https://github.com/Raidiant-io/notifai/compare/protocol-v8.1.3...protocol-v8.1.4) (2026-10-01)


### Bug Fixes

* submit questions immediately and simplify delivery ownership ([#225](https://github.com/Raidiant-io/notifai/issues/225)) ([2a50902](https://github.com/Raidiant-io/notifai/commit/2a50902d25d34e8cdf04109a8eccdf12702d2251))

## [8.1.3](https://github.com/Raidiant-io/notifai/compare/protocol-v8.1.2...protocol-v8.1.3) (2026-09-30)

## [8.1.2](https://github.com/Raidiant-io/notifai/compare/protocol-v8.1.1...protocol-v8.1.2) (2026-09-29)

## [8.1.1](https://github.com/Raidiant-io/notifai/compare/protocol-v8.1.0...protocol-v8.1.1) (2026-09-27)

## [8.1.0](https://github.com/Raidiant-io/notifai/compare/protocol-v8.0.3...protocol-v8.1.0) (2026-09-25)


### Features

* **cli:** deliver session notes and answer edits ([#199](https://github.com/Raidiant-io/notifai/issues/199)) ([21aa89e](https://github.com/Raidiant-io/notifai/commit/21aa89e0ff2a3f4c91bbcdfda1930d90e83f94bc))

## [8.0.3](https://github.com/Raidiant-io/notifai/compare/protocol-v8.0.2...protocol-v8.0.3) (2026-09-23)

## [8.0.2](https://github.com/Raidiant-io/notifai/compare/protocol-v8.0.1...protocol-v8.0.2) (2026-09-23)

## [8.0.1](https://github.com/Raidiant-io/notifai/compare/protocol-v8.0.0...protocol-v8.0.1) (2026-09-22)

## [8.0.0](https://github.com/Raidiant-io/notifai/compare/protocol-v7.0.4...protocol-v8.0.0) (2026-09-20)


### ⚠ BREAKING CHANGES

* **protocol:** support recovered request history and replies ([#179](https://github.com/Raidiant-io/notifai/issues/179))

### Features

* **protocol:** support recovered request history and replies ([#179](https://github.com/Raidiant-io/notifai/issues/179)) ([f4c0d5a](https://github.com/Raidiant-io/notifai/commit/f4c0d5a716f3f7b1fc63b124737ac9083e32724b))

## [7.0.4](https://github.com/Raidiant-io/notifai/compare/protocol-v7.0.3...protocol-v7.0.4) (2026-09-20)

## [7.0.3](https://github.com/Raidiant-io/notifai/compare/protocol-v7.0.2...protocol-v7.0.3) (2026-09-20)

## [7.0.2](https://github.com/Raidiant-io/notifai/compare/protocol-v7.0.1...protocol-v7.0.2) (2026-09-20)

## [7.0.1](https://github.com/Raidiant-io/notifai/compare/protocol-v7.0.0...protocol-v7.0.1) (2026-09-20)

## [7.0.0](https://github.com/Raidiant-io/notifai/compare/protocol-v6.1.5...protocol-v7.0.0) (2026-09-06)


### ⚠ BREAKING CHANGES

* **protocol:** `SoundView.contract_marker`, `SoundArtifactContractMarker`, `SoundLibraryManifestEntry`, `RecoverSoundLibraryChallengeRequest`, `RecoverSoundLibraryChallengeResponse`, and `ReportSoundLibraryReceiptRequest` are removed. `buildSoundLibrarySyncEnvelope` and `buildFcmSoundLibrarySyncEnvelope` take no argument.

### Code Refactoring

* **protocol:** drop sound receipt and marker types ([#160](https://github.com/Raidiant-io/notifai/issues/160)) ([3f069a2](https://github.com/Raidiant-io/notifai/commit/3f069a2f532e9d0e2c3ef85228717c008312ed73))

## [6.1.5](https://github.com/Raidiant-io/notifai/compare/protocol-v6.1.4...protocol-v6.1.5) (2026-09-06)


### Bug Fixes

* **protocol:** support pending sound receipt recovery ([#158](https://github.com/Raidiant-io/notifai/issues/158)) ([9e215b2](https://github.com/Raidiant-io/notifai/commit/9e215b28e1f89c5158fa4bc6cbd9c0503be3775e))

## [6.1.4](https://github.com/Raidiant-io/notifai/compare/protocol-v6.1.3...protocol-v6.1.4) (2026-09-05)

## [6.1.3](https://github.com/Raidiant-io/notifai/compare/protocol-v6.1.2...protocol-v6.1.3) (2026-09-04)

## [6.1.2](https://github.com/Raidiant-io/notifai/compare/protocol-v6.1.1...protocol-v6.1.2) (2026-09-04)

## [6.1.1](https://github.com/Raidiant-io/notifai/compare/protocol-v6.1.0...protocol-v6.1.1) (2026-09-03)

## [6.1.0](https://github.com/Raidiant-io/notifai/compare/protocol-v6.0.8...protocol-v6.1.0) (2026-09-03)


### Features

* add authored notification summaries ([#138](https://github.com/Raidiant-io/notifai/issues/138)) ([b9a27a1](https://github.com/Raidiant-io/notifai/commit/b9a27a1e3787b645a62dd20ceef7c9997963ca63))


### Bug Fixes

* align the protocol wire, close usage, and distribution docs ([#132](https://github.com/Raidiant-io/notifai/issues/132)) ([58d9feb](https://github.com/Raidiant-io/notifai/commit/58d9feb6295bc9cdf04efd6226df59b76abed529))

## [6.0.8](https://github.com/Raidiant-io/notifai/compare/protocol-v6.0.7...protocol-v6.0.8) (2026-08-31)

## [6.0.7](https://github.com/Raidiant-io/notifai/compare/protocol-v6.0.6...protocol-v6.0.7) (2026-08-31)

## [6.0.6](https://github.com/Raidiant-io/notifai/compare/protocol-v6.0.5...protocol-v6.0.6) (2026-08-31)


### Bug Fixes

* **protocol:** restore publish contract ordering ([#124](https://github.com/Raidiant-io/notifai/issues/124)) ([6426c64](https://github.com/Raidiant-io/notifai/commit/6426c644bc02fe9c6f68afb98f0be52b0133d9ce))

## [6.0.5](https://github.com/Raidiant-io/notifai/compare/protocol-v6.0.4...protocol-v6.0.5) (2026-08-31)


### Bug Fixes

* **cli:** prevent service contract skew ([458e817](https://github.com/Raidiant-io/notifai/commit/458e817c4e0a134a1febdb3d42606bced21fe112))

## [6.0.4](https://github.com/Raidiant-io/notifai/compare/protocol-v6.0.3...protocol-v6.0.4) (2026-08-30)


### Bug Fixes

* **cli:** resolve Codex session titles without Orca ([#118](https://github.com/Raidiant-io/notifai/issues/118)) ([aabaaf4](https://github.com/Raidiant-io/notifai/commit/aabaaf4b000b7427681d2f2ad878505ff608aeb1))

## [6.0.3](https://github.com/Raidiant-io/notifai/compare/protocol-v6.0.2...protocol-v6.0.3) (2026-08-30)


### Bug Fixes

* **cli:** support Node 20.12 and minimize package contents ([#108](https://github.com/Raidiant-io/notifai/issues/108)) ([316691b](https://github.com/Raidiant-io/notifai/commit/316691bac1e33562a6c95f76bed56a9d84201623))

## [6.0.2](https://github.com/Raidiant-io/notifai/compare/protocol-v6.0.1...protocol-v6.0.2) (2026-08-29)


### Bug Fixes

* **cli:** harden launch reliability ([dc34f5d](https://github.com/Raidiant-io/notifai/commit/dc34f5d20531bc8ea75b7f2cfcd884203bc4cefd))
* **cli:** stop pairing on the real no-access blocker ([#101](https://github.com/Raidiant-io/notifai/issues/101)) ([6a8f07d](https://github.com/Raidiant-io/notifai/commit/6a8f07d91d1e90553ae57725076973d9f6a605d8))

## [6.0.1](https://github.com/Raidiant-io/notifai/compare/protocol-v6.0.0...protocol-v6.0.1) (2026-08-29)

## [6.0.0](https://github.com/Raidiant-io/notifai/compare/protocol-v5.0.2...protocol-v6.0.0) (2026-08-28)


### ⚠ BREAKING CHANGES

* require Node 22 and defer Windows CI ([#90](https://github.com/Raidiant-io/notifai/issues/90))

### Features

* align Agent Session naming and avatar revisions ([#95](https://github.com/Raidiant-io/notifai/issues/95)) ([cc764b1](https://github.com/Raidiant-io/notifai/commit/cc764b195129c8a14eee6c49e043d055417c553f))
* custom notification sounds — catalog refs, canonical WAV, silent library sync ([#94](https://github.com/Raidiant-io/notifai/issues/94)) ([c0b072c](https://github.com/Raidiant-io/notifai/commit/c0b072ce8aced01bdef25444eab1f60785684da7))
* require Node 22 and defer Windows CI ([#90](https://github.com/Raidiant-io/notifai/issues/90)) ([30a8a22](https://github.com/Raidiant-io/notifai/commit/30a8a22b0cb7df8448cee61b55d8593d24c13fdf))


### Bug Fixes

* restore meaningful sessions and mobile sound contracts ([#96](https://github.com/Raidiant-io/notifai/issues/96)) ([764c040](https://github.com/Raidiant-io/notifai/commit/764c0408d9152676d8ec102532cb2d600313ec92))

## [5.0.2](https://github.com/Raidiant-io/notifai/compare/protocol-v5.0.1...protocol-v5.0.2) (2026-08-28)

## [5.0.1](https://github.com/Raidiant-io/notifai/compare/protocol-v5.0.0...protocol-v5.0.1) (2026-08-27)


### Bug Fixes

* publish canonical Project and Agent Session language ([e4a44b0](https://github.com/Raidiant-io/notifai/commit/e4a44b01520fdc35f9b1d31024a2ce4c9f1adbc1))

## [5.0.0](https://github.com/Raidiant-io/notifai/compare/protocol-v4.1.0...protocol-v5.0.0) (2026-08-25)


### ⚠ BREAKING CHANGES

* **protocol:** begin-pairing requests must include confirmation_hash, and dashboard pairing actions require the full code and confirmation secret.
* notification drafts and evidence snapshots no longer carry an `event` field.

### Features

* **protocol:** require proof for pairing actions ([#69](https://github.com/Raidiant-io/notifai/issues/69)) ([ad3d5dc](https://github.com/Raidiant-io/notifai/commit/ad3d5dc593ae7248abb487a0574b5af9ada99506))
* remove send --event and the protocol event field ([#67](https://github.com/Raidiant-io/notifai/issues/67)) ([7dde05f](https://github.com/Raidiant-io/notifai/commit/7dde05f6161fc3474a637c71abe47d54aacf50a9))


### Bug Fixes

* **cli:** pin signed-in origin and redact sensitive local logs ([#59](https://github.com/Raidiant-io/notifai/issues/59)) ([7dffafb](https://github.com/Raidiant-io/notifai/commit/7dffafb1e2ebbc307adb99ab9638e8ad3787e776))
* make user-resumable blockers answerable ([#62](https://github.com/Raidiant-io/notifai/issues/62)) ([22e78b5](https://github.com/Raidiant-io/notifai/commit/22e78b5b66c7a1eb2a39ca78675e21a1e82459a9))
* name press-and-hold on closed-choice iPhone banners ([#68](https://github.com/Raidiant-io/notifai/issues/68)) ([419c7f8](https://github.com/Raidiant-io/notifai/commit/419c7f8d389889662fad45f516fd0cef33c3e344))

## [4.1.0](https://github.com/Raidiant-io/notifai/compare/protocol-v4.0.0...protocol-v4.1.0) (2026-08-24)


### Features

* add Android protocol and CLI support ([cccc3d1](https://github.com/Raidiant-io/notifai/commit/cccc3d185cbac499651709dbd34d61fd847e9570))
* add Android protocol and CLI support ([faf2e23](https://github.com/Raidiant-io/notifai/commit/faf2e234b393a2edfbad60cb50c1da18025309fd))

## [4.0.0](https://github.com/Raidiant-io/notifai/compare/protocol-v3.0.0...protocol-v4.0.0) (2026-08-20)


### ⚠ BREAKING CHANGES

* remove the sessionLabelFromId protocol export.

### Features

* use semantic session names ([4920cd3](https://github.com/Raidiant-io/notifai/commit/4920cd35acfdc101455d52e8502fe50df3845e79))


### Bug Fixes

* **cli:** harden frozen session labels ([cbb619f](https://github.com/Raidiant-io/notifai/commit/cbb619ff3e4a361ff0544c27b3d8b6101c9ecdda))

## [3.0.0](https://github.com/Raidiant-io/notifai/compare/protocol-v2.0.0...protocol-v3.0.0) (2026-08-18)


### ⚠ BREAKING CHANGES

* **compatibility:** the protocol lifecycle vocabulary no longer includes superseded.
* **protocol:** Device registration no longer accepts the reply protocol integer.

### Features

* **compatibility:** preserve baseline delivery across client skew ([f5fe1d1](https://github.com/Raidiant-io/notifai/commit/f5fe1d1c7c5c7b1f80906d01e3b23a1061ba7f1c))
* **protocol:** negotiate named client capabilities ([873973b](https://github.com/Raidiant-io/notifai/commit/873973b98c4d91ed585ac85b6ac8abd267573f01))

## [2.0.0](https://github.com/Raidiant-io/notifai/compare/protocol-v1.0.0...protocol-v2.0.0) (2026-08-16)


### ⚠ BREAKING CHANGES

* `notifai send` now requires --kind. The account preference `agent_acknowledgements_enabled` is renamed to `agent_acknowledgement_text_enabled` and governs only the written reply.

### Features

* make kind required and carry attention, and always acknowledge an answer ([07e7c21](https://github.com/Raidiant-io/notifai/commit/07e7c216d52f3041e50ce5c7ec1ce4a3f8491e64))

## [1.0.0](https://github.com/Raidiant-io/notifai/compare/protocol-v0.6.0...protocol-v1.0.0) (2026-08-15)


### ⚠ BREAKING CHANGES

* **protocol:** `presentation.detail` is removed; `presentation.image` is replaced by the ordered `presentation.media` collection; the top-level `session` field is replaced by the structured `source` context; the APNs custom payload replaces `has_detail` with `media_count`.

### Features

* add unified notification content and source context ([3e6479a](https://github.com/Raidiant-io/notifai/commit/3e6479ae22c64c6886c1e919ba3183486e408596))
* add unified notification content and source context ([2473ed5](https://github.com/Raidiant-io/notifai/commit/2473ed51df42b56652435c611a57f3751fa484f5))


### Bug Fixes

* attribute the unified-content break and propagate workspace dependency bumps ([cb438ce](https://github.com/Raidiant-io/notifai/commit/cb438cec76de9b393d7673554dc440a764887f76))
* **protocol:** document the unified wire contract ([99053b5](https://github.com/Raidiant-io/notifai/commit/99053b5c7e6f0755bbba45d06bad048cfb98812e))

## [0.6.0](https://github.com/Raidiant-io/notifai/compare/protocol-v0.5.0...protocol-v0.6.0) (2026-08-14)


### Features

* **protocol:** add billing error statuses ([f7cbca2](https://github.com/Raidiant-io/notifai/commit/f7cbca2663469776d079787fa3b608bcecd40f45))
* **protocol:** expose media upload finalization ([290f050](https://github.com/Raidiant-io/notifai/commit/290f0507442ab3ac87ed57380273f8f5419b3616))
* require authoritative media upload finalization ([1150ffe](https://github.com/Raidiant-io/notifai/commit/1150ffe18d004da4f9809be08f3b5875b31d3a21))

## [0.5.0](https://github.com/Raidiant-io/notifai/compare/protocol-v0.4.1...protocol-v0.5.0) (2026-08-13)


### Features

* **protocol:** add feedback submit request and response types ([2ad392d](https://github.com/Raidiant-io/notifai/commit/2ad392d4989e157be85b087950d31659224144f3))


### Bug Fixes

* **cli:** isolate Codex hooks and reply routing ([#1](https://github.com/Raidiant-io/notifai/issues/1)) ([d060b6a](https://github.com/Raidiant-io/notifai/commit/d060b6a18b5937d82f74619a6c1bc711243be26c))

## [0.4.1](https://github.com/Raidiant-io/notifai/compare/protocol-v0.4.0...protocol-v0.4.1) (2026-08-13)


### Bug Fixes

* **cli:** isolate Codex hooks and reply routing ([#1](https://github.com/Raidiant-io/notifai/issues/1)) ([d060b6a](https://github.com/Raidiant-io/notifai/commit/d060b6a18b5937d82f74619a6c1bc711243be26c))

## [Unreleased]

## [0.4.0] - 2026-08-13

### Added

- SubmitFeedbackRequest and SubmitFeedbackResponse for consented feedback, including an optional gzip+base64 log slice.

## [0.3.0] - 2026-08-12

### Added

- Additive submission protocol updates required by CLI 0.4.0.

## [0.2.0] - 2026-08-09

### Changed

- **BREAKING** A reply request carries a question set instead of a single kind/choices pair. The old reply shape is rejected.

## [0.1.2] - 2026-08-08

### Added

- Account-access status.
- Companion-device support bridge.
- Notification-defaults schema changes.

## [0.1.1] - 2026-08-05

### Added

- Receipt and setup contract fields needed by the first published CLI.

## [0.1.0] - 2026-08-05

### Added

- First public release of the client-visible wire contract.

[unreleased]: https://github.com/Raidiant-io/notifai/compare/protocol-v0.4.0...HEAD
[0.4.0]: https://github.com/Raidiant-io/notifai/compare/protocol-v0.3.0...protocol-v0.4.0
[0.3.0]: https://github.com/Raidiant-io/notifai/compare/protocol-v0.2.0...protocol-v0.3.0
[0.2.0]: https://github.com/Raidiant-io/notifai/compare/protocol-v0.1.2...protocol-v0.2.0
[0.1.2]: https://github.com/Raidiant-io/notifai/compare/protocol-v0.1.1...protocol-v0.1.2
[0.1.1]: https://github.com/Raidiant-io/notifai/compare/protocol-v0.1.0...protocol-v0.1.1
[0.1.0]: https://github.com/Raidiant-io/notifai/releases/tag/protocol-v0.1.0
