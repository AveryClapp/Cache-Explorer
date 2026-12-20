# Changelog

## [1.8.0](https://github.com/AveryClapp/Cache-Explorer/compare/v1.7.0...v1.8.0) (2026-12-20)


### Features

* add an optional local source appendix and restrict shared reports to summary fields ([9bd8e99](https://github.com/AveryClapp/Cache-Explorer/commit/9bd8e9921b6e54e5ac20991b7da9c0d47078e66e))
* add bounded offline placement, store coalescing and speculative-fill experiments ([1c1dbc1](https://github.com/AveryClapp/Cache-Explorer/commit/1c1dbc1c7495f11445f05ed9f466b44432d0ee73))
* add Hardware Lab scenarios and broader CPU model evidence ([ebe91f6](https://github.com/AveryClapp/Cache-Explorer/commit/ebe91f6cfd6ab91fb0310156bab43be53e9b3444))
* add local binary hotspot workspace and decompiler Preview adapters ([13df412](https://github.com/AveryClapp/Cache-Explorer/commit/13df412bb3d8b15372bb4775929797fd6adb833d))
* add local PDB attribution for x86 code hotspots ([1d73bc0](https://github.com/AveryClapp/Cache-Explorer/commit/1d73bc08b2547c27aac47511484c03b241d2b0f9))
* add source-aware VS Code hints and compare trusted action inputs against a base commit ([3085c87](https://github.com/AveryClapp/Cache-Explorer/commit/3085c87628094d0a8032c0c7d321d39d42d4704a))
* add versioned x86 code attribution ([7367756](https://github.com/AveryClapp/Cache-Explorer/commit/7367756604160ea212063fcdba8e15fd3885a79d))
* add Windows x86 clang-cl capture foundation ([0aec365](https://github.com/AveryClapp/Cache-Explorer/commit/0aec36537c4512166deeb49f195db583cec9d81e))
* capture uninstrumented Windows x86 binaries with Intel Pin ([6cffdbc](https://github.com/AveryClapp/Cache-Explorer/commit/6cffdbc4522a4761b2d8d8eccd3e60feaa16c8de))
* compare saved summaries and share source-free, printable run reports ([5882651](https://github.com/AveryClapp/Cache-Explorer/commit/5882651a713aeac2e3a227bac333824e145ae91e))
* **frontend:** apply design review quick wins ([a22728d](https://github.com/AveryClapp/Cache-Explorer/commit/a22728d772fda8a24f4fb8144394832e4b74ec59))
* **frontend:** compare editable CPU runs directly in Analyze ([7b5d5ff](https://github.com/AveryClapp/Cache-Explorer/commit/7b5d5ff3cb8d9750424ddf2b8e551c931d2337cb))
* **frontend:** group comparison views under one Compare destination ([15009a7](https://github.com/AveryClapp/Cache-Explorer/commit/15009a763ae5f2b8667b6991b359ad51b6d38e8b))
* **frontend:** simplify launch, results and Hardware Lab surfaces ([ab40ea0](https://github.com/AveryClapp/Cache-Explorer/commit/ab40ea0b5251226bf20508a25f39e151ffbd94df))
* inspect bounded memory timelines, locality patterns and cross-core contention ([47d75ea](https://github.com/AveryClapp/Cache-Explorer/commit/47d75eae010dab32404a2783f2f164df851445af))
* prepare Hardware Explorer preview ([28beff1](https://github.com/AveryClapp/Cache-Explorer/commit/28beff1503a39e4871f3eaeec9c6eb97413a96a3))
* prepare Hardware Explorer preview ([748a042](https://github.com/AveryClapp/Cache-Explorer/commit/748a042ebdbfe5d4b676d250d1c4cf61d4eb7082))
* promote product navigation and defer editor ([07e9c7a](https://github.com/AveryClapp/Cache-Explorer/commit/07e9c7a967a604549e7f4960a3994fe422531c78))
* rank hot lines by L1 misses, memory misses, stall cycles or mispredicts ([fe022d2](https://github.com/AveryClapp/Cache-Explorer/commit/fe022d2216ea5cef547c11d80a608b54723e7aa8))
* report trace completeness for LLVM runtime traces ([d6a0996](https://github.com/AveryClapp/Cache-Explorer/commit/d6a099636f833af155bedb6351e684eb5a0c1d80))
* reuse identical complete CLI replays with a bounded private cache ([28d213a](https://github.com/AveryClapp/Cache-Explorer/commit/28d213a9fdf2a6f1d92f95e76bc4190a7795c045))
* suggest AST-checked loop interchange and verify trusted examples against complete traces ([7923846](https://github.com/AveryClapp/Cache-Explorer/commit/7923846fa2e6bbd7b93c6bebefda7511abefbe4f))
* symbolize Pin EXE and DLL instruction sites independently ([b09eed3](https://github.com/AveryClapp/Cache-Explorer/commit/b09eed34bc26b0b79bbb2a0b08405e41aa57df97))


### Bug Fixes

* address review of the hardening and polish commits ([1109fa5](https://github.com/AveryClapp/Cache-Explorer/commit/1109fa5a70b664abb72347ce433bdeaf3609812b))
* allow corrected replays to supersede invalid base measurements ([a53348a](https://github.com/AveryClapp/Cache-Explorer/commit/a53348a9d75c931b66a0f233e3fd09eb2450ae47))
* block sandbox admission during cancellation and refresh readiness ([6ab6742](https://github.com/AveryClapp/Cache-Explorer/commit/6ab6742dfc521c4d116938308441bd17acf64b73))
* clean failed replay writes without discarding simulator output ([4cd0a43](https://github.com/AveryClapp/Cache-Explorer/commit/4cd0a43d1b9c628de2d8c6ee4409a6236cc03a09))
* clear frontend hook warnings ([ddcd624](https://github.com/AveryClapp/Cache-Explorer/commit/ddcd624b349d476a5ecf4c76a5206864c302d9bc))
* close Hardware Explorer readiness gaps ([b987dfa](https://github.com/AveryClapp/Cache-Explorer/commit/b987dfac5650b3db1a920ccf61032d4d505ddaad))
* close Hardware Explorer release audit gaps ([27827a8](https://github.com/AveryClapp/Cache-Explorer/commit/27827a861c633e462caea9cd4e9a3ca9461eb3d4))
* compare unrounded counts and isolate matrix reports and cache annotations ([7c0e525](https://github.com/AveryClapp/Cache-Explorer/commit/7c0e525285e4eeea0d6b42319fa327a34936d4b7))
* count dirty back-invalidations and clean instruction promotions ([cc556fc](https://github.com/AveryClapp/Cache-Explorer/commit/cc556fc4f95f9d0c1b0cb43102e83c0a71553053))
* distinguish data forwards and invalidations and make every L1 set accessible ([ef1744d](https://github.com/AveryClapp/Cache-Explorer/commit/ef1744d0f54fc74259fe23c2982a93855fb39d5b))
* downgrade clean peer copies and omit skipped-segment histories ([4bd6e84](https://github.com/AveryClapp/Cache-Explorer/commit/4bd6e84c507755ec70b4cce830a7435966bca406))
* enforce sandbox cleanup and separate CI validation from package publication ([ced4917](https://github.com/AveryClapp/Cache-Explorer/commit/ced49176577c0c1cab343c5664d242e7d500439e))
* enforce single-core inclusion and exclusive placement and add optional L1 victim buffer ([adacfa7](https://github.com/AveryClapp/Cache-Explorer/commit/adacfa76e4fd9923a1d5ff2c5652332089303d0d))
* fail on invalid performance baselines and chart scheduled replay history ([bab527e](https://github.com/AveryClapp/Cache-Explorer/commit/bab527e6474d12ab9eb3167caf71861d7b70f307))
* flush on peer accesses and add explicit time and energy assumptions ([b7f80f3](https://github.com/AveryClapp/Cache-Explorer/commit/b7f80f3b9b8601742f9418399af6afbc04427000))
* **frontend:** keep bottleneck estimates in experiment templates ([9819ec9](https://github.com/AveryClapp/Cache-Explorer/commit/9819ec9d2abb1a98f734e69987ef31f0691ed44f))
* **frontend:** restore editor hot-line decorations and stable compare keys ([237b765](https://github.com/AveryClapp/Cache-Explorer/commit/237b76555eb262454cb7c0d2ec3ad0d6261ded6c))
* **frontend:** restore embedded runs and align shortcuts, reports and workload retries ([675179b](https://github.com/AveryClapp/Cache-Explorer/commit/675179be8cfd4cb5ae918a81fdb93a2de936cd75))
* harden analysis pipeline failure modes found in review ([a9fff86](https://github.com/AveryClapp/Cache-Explorer/commit/a9fff862646f20b5f2522adbd69fac5a0a62d5f1))
* harden LLVM package installs ([13187c8](https://github.com/AveryClapp/Cache-Explorer/commit/13187c8f48f77718d3146284d5ee12995ffbab67))
* harden x86 capture and versioned trace ingestion ([3f7074d](https://github.com/AveryClapp/Cache-Explorer/commit/3f7074db64fca58daabcbfcc95997c186fc09468))
* invalidate replay entries across concurrent simulator rebuilds ([5463e53](https://github.com/AveryClapp/Cache-Explorer/commit/5463e53207bb262af3bed0c5ec67a0e5babe9865))
* isolate replay slots from unrelated files and validate options before dispatch ([55e72f7](https://github.com/AveryClapp/Cache-Explorer/commit/55e72f7b472f2fb5dc16b5e8887adb9a4922e9fe))
* keep product navigation readable across viewport sizes ([722bf04](https://github.com/AveryClapp/Cache-Explorer/commit/722bf0424969d5d3c6c8198f32b3f650b75db881))
* keep speculative hints on one line and placement stable across trials ([ee72645](https://github.com/AveryClapp/Cache-Explorer/commit/ee7264531b3660f658c64aba291cb4286ac0e747))
* keep split editors, cache settings and paired measurements independent ([1147aa7](https://github.com/AveryClapp/Cache-Explorer/commit/1147aa761b4359f8cdef808091717e3cab6839cf))
* normalize release image references ([1b15341](https://github.com/AveryClapp/Cache-Explorer/commit/1b15341294568c19432a9d4c0a73232391396430))
* package workloads in backend image ([37a8231](https://github.com/AveryClapp/Cache-Explorer/commit/37a82313100d21bee02fea00858f59e540f534dd))
* pin Clang and require full trace provenance for verified loop comparisons ([769aa61](https://github.com/AveryClapp/Cache-Explorer/commit/769aa6121aedc2fe8502bb052fd14cff0e984ee5))
* preserve binary profiles and refresh decompiler navigation safely ([7259d01](https://github.com/AveryClapp/Cache-Explorer/commit/7259d01cf73559de8e26c12dda43a6727864b43d))
* preserve complete instruction and source costs in sensitivity reports ([361f5b6](https://github.com/AveryClapp/Cache-Explorer/commit/361f5b6d5b3d6f9f2a7676b159f6e7cdaed39c91))
* preserve dirty victims and distinguish buffer hits from L2 accesses ([3b88f5e](https://github.com/AveryClapp/Cache-Explorer/commit/3b88f5e7e013a0fad938ac0fda45c3c74ca8d7fe))
* preserve early PDB rejection diagnostics ([a54aef6](https://github.com/AveryClapp/Cache-Explorer/commit/a54aef68c9c11b6a7a1651050e89315857bd1afc))
* preserve late false sharing evidence and handle legacy captures explicitly ([c406773](https://github.com/AveryClapp/Cache-Explorer/commit/c406773c402aab5d067b28e96d82a247fc9f1f7a))
* preserve split edits through shared reports and synchronize saved history ([fc74276](https://github.com/AveryClapp/Cache-Explorer/commit/fc742769779867268a78a220f3730f28ac74897e))
* publish the validated OCI artifact and verify abnormal Docker exits ([43fa30e](https://github.com/AveryClapp/Cache-Explorer/commit/43fa30e9ec99c7baa9c95b79c53d16bbf9fdd1c9))
* recognize PDB functions by their symbol tag ([b28a6bc](https://github.com/AveryClapp/Cache-Explorer/commit/b28a6bc9de5654c42978758905438e5596eb4051))
* refresh shared links on navigation and retain model settings and missing rates ([9d03b82](https://github.com/AveryClapp/Cache-Explorer/commit/9d03b82cc8e06b13b3b1368d10098cd6b0dc9983))
* reject Pin argument forms that silently change target launches ([44fac9a](https://github.com/AveryClapp/Cache-Explorer/commit/44fac9afc8c61db5d3e991aa5a20079739ff5eba))
* release capture readers after normalization failures ([0d331b4](https://github.com/AveryClapp/Cache-Explorer/commit/0d331b4b91bb1c3115b8d00f94e8a6f703119919))
* repair the demo video and README embed ([668bb87](https://github.com/AveryClapp/Cache-Explorer/commit/668bb874a3ab410c33847aa8d37f918b7c4735be)), closes [#92](https://github.com/AveryClapp/Cache-Explorer/issues/92)
* require comparable full-fidelity action runs and paginate report lookups ([f793f33](https://github.com/AveryClapp/Cache-Explorer/commit/f793f33781be52767b1139e3e6524967de485ff9))
* require complete calibration windows and measure per-profile prediction errors ([d490661](https://github.com/AveryClapp/Cache-Explorer/commit/d4906612ced78d4b98173214315e3cad160b5f3a))
* retain existing hotspot schema when victim storage is unused ([bcc287e](https://github.com/AveryClapp/Cache-Explorer/commit/bcc287ebb743a2777380782d549eda2c9f1fbd08))
* retain launch actions in compact viewports ([0c11392](https://github.com/AveryClapp/Cache-Explorer/commit/0c113928926ab0899dc4dce11327fb1e42d8c9c7))
* retry LLVM signing key downloads ([fb2359d](https://github.com/AveryClapp/Cache-Explorer/commit/fb2359d21a8be2ab65d701f3586e872164f9dca4))
* **runtime:** clear subtype bits from serialized addresses ([a084cd9](https://github.com/AveryClapp/Cache-Explorer/commit/a084cd9a43c26fab93ec3ae2888b026266c48127)), closes [#90](https://github.com/AveryClapp/Cache-Explorer/issues/90)
* **sandbox:** report trace completeness for C, C++ and Rust sandbox runs ([9bc530f](https://github.com/AveryClapp/Cache-Explorer/commit/9bc530fca1e3bbc8bed2b1d9996fd7f2b588cf93))
* separate profile evidence and require timing samples and error bounds ([571d821](https://github.com/AveryClapp/Cache-Explorer/commit/571d821253f2827251fbaee585246e818eccc3fd))
* **server:** guard route variants and reap cancelled and timed-out analyses ([0f39ab2](https://github.com/AveryClapp/Cache-Explorer/commit/0f39ab2dfb887665cfc154df6aa766295176fc86))
* stabilize false-sharing workload check ([a6dfe94](https://github.com/AveryClapp/Cache-Explorer/commit/a6dfe9469893d9bc43419692228bb73d765ef5bf))
* stabilize release validation and Docker builds ([#85](https://github.com/AveryClapp/Cache-Explorer/issues/85)) ([e282811](https://github.com/AveryClapp/Cache-Explorer/commit/e2828114a049222c29f39547b5f3bb07289a8159))
* start Pin capture at application entry and verify useful cache hotspots ([7b44b3e](https://github.com/AveryClapp/Cache-Explorer/commit/7b44b3e03bd89dc8cf6b483bc349f3b39f314560))
* suppress unavailable clang-cl coverage runtime ([deb49b2](https://github.com/AveryClapp/Cache-Explorer/commit/deb49b294fdd75a6cd2fd83ed626e3542f8ca146))
* use built-in clang-cl instrumentation ([7f2cb10](https://github.com/AveryClapp/Cache-Explorer/commit/7f2cb1045645af29adc5069769477067de282cb8))
* use project coverage runtime on Windows ([8a10eb3](https://github.com/AveryClapp/Cache-Explorer/commit/8a10eb3277abc1fa88403963cd5b43db1e031875))
* validate captured PE identities and diagnose Pin argument forwarding ([e02ac7e](https://github.com/AveryClapp/Cache-Explorer/commit/e02ac7e597e4270d0d6a184ca6bf5a90c893fc97))
* validate paired metric bounds and AMD generation identity ([13d574c](https://github.com/AveryClapp/Cache-Explorer/commit/13d574c68498e78f3d0f281e85cf67eda5300887))
* validate standalone PDB loads by GUID and age ([b3ae781](https://github.com/AveryClapp/Cache-Explorer/commit/b3ae7814856e3875c906495c3a3ea63ee9736706))
* verify sandbox restart state and bind cache entries to pinned images ([19b087c](https://github.com/AveryClapp/Cache-Explorer/commit/19b087cf0172f6b3657d22253040ee6ebf772345))
* verify trace completeness in CI and correct VS Code results and source navigation ([57227be](https://github.com/AveryClapp/Cache-Explorer/commit/57227be090c2913faf0051ae834568429a95d1a1))


### Performance Improvements

* bound the default experiment trace ([871a7e2](https://github.com/AveryClapp/Cache-Explorer/commit/871a7e25e781627f88668d0f2a54fc81ada0525d))
* reuse access history for timeline rows and test history expiry ([cab0540](https://github.com/AveryClapp/Cache-Explorer/commit/cab05400d49b2cecefd61287788ec27a49ae8702))
* **server:** skip full share-table prune scans while usage is known to be under caps ([8c5e444](https://github.com/AveryClapp/Cache-Explorer/commit/8c5e4441f5b59b6a3d1f9e41e42ef577529a720c))

## [1.7.0](https://github.com/AveryClapp/Cache-Explorer/compare/v1.6.0...v1.7.0) (2026-09-03)


### Features

* add 'pin' subcommand to cache-explore CLI ([6c8c041](https://github.com/AveryClapp/Cache-Explorer/commit/6c8c041ef741be9288abd5db62b1217b44f8bc9e))
* add branch pattern workload contract ([5e66d7c](https://github.com/AveryClapp/Cache-Explorer/commit/5e66d7c7ff534b4741919ee45c91ffbe8e57ae58))
* add cache explorer doctor command ([8e07561](https://github.com/AveryClapp/Cache-Explorer/commit/8e075612e5095e658d6978470ae13ff85cd522a8))
* add calibration evidence packets ([e97a106](https://github.com/AveryClapp/Cache-Explorer/commit/e97a1064fa3baedfe17867f3090e53fbb8dea459))
* add conv2d kernel experiment ([eeb5a49](https://github.com/AveryClapp/Cache-Explorer/commit/eeb5a49ab18681d8eee971147ca38cf2a6312732))
* add copyable error diagnostics ([4c81b77](https://github.com/AveryClapp/Cache-Explorer/commit/4c81b77bf44565d3ce304feae8f0f5a0e013d400))
* add copyable result repro command ([90b7cf2](https://github.com/AveryClapp/Cache-Explorer/commit/90b7cf213e09ae7b4613b56fa96a71bdbcee51c9))
* add default false sharing smoke workload ([1c55178](https://github.com/AveryClapp/Cache-Explorer/commit/1c551786c9bb64e8f53c367533badb50a07c34c4))
* add hardware bottleneck summary ([0b1919f](https://github.com/AveryClapp/Cache-Explorer/commit/0b1919f79087d1b5c1abea502f1c1ea061e980ab))
* add hardware experiment endpoint ([96a8caa](https://github.com/AveryClapp/Cache-Explorer/commit/96a8caac5058981602f4e6624ee5449fe3c8db24))
* add hardware experiment modal ([7b72496](https://github.com/AveryClapp/Cache-Explorer/commit/7b72496fe9363e5573c3ad210d4ec80bafc04c65))
* add hardware experiment runner ([32f2d4a](https://github.com/AveryClapp/Cache-Explorer/commit/32f2d4a8e01dbe463ee5b17905c758a3a52f181f))
* add hardware experiment templates ([d1bcbf8](https://github.com/AveryClapp/Cache-Explorer/commit/d1bcbf8a1c7b2035041328024a099274dd36846c))
* add hardware explorer foundation ([8913092](https://github.com/AveryClapp/Cache-Explorer/commit/89130924d5699f373d4916a4002951898c686908))
* add hardware explorer modal ([2a804ec](https://github.com/AveryClapp/Cache-Explorer/commit/2a804ec48817d06d678db9caf00969440c6272f5))
* add hardware model contract ([671b2a9](https://github.com/AveryClapp/Cache-Explorer/commit/671b2a9457ad588d2287986e700968bcddb34a2b))
* add hardware profiles cli ([c4a3283](https://github.com/AveryClapp/Cache-Explorer/commit/c4a3283ed26bd533379e5d2e2baa3159b94ad163))
* add image blur workload snapshot ([0e45c96](https://github.com/AveryClapp/Cache-Explorer/commit/0e45c9636f3c701c142217aeb55ee9b6ae98445c))
* add opt-in stress workloads ([27637f2](https://github.com/AveryClapp/Cache-Explorer/commit/27637f2e28c835b172894564fbe8a3d95546aeea))
* add prefetch workload contract ([8c786d0](https://github.com/AveryClapp/Cache-Explorer/commit/8c786d07f855a23d1acb524e5ad6c5c041d16791))
* add reproducible result provenance ([ead5c46](https://github.com/AveryClapp/Cache-Explorer/commit/ead5c46cb5c54f8b488e4ac76c3de5865f7eb64d))
* add result provenance metadata ([7c5d5bb](https://github.com/AveryClapp/Cache-Explorer/commit/7c5d5bb8331c79fb1877c484c609e7bc67d45010))
* add Rust language support to frontend ([89e6172](https://github.com/AveryClapp/Cache-Explorer/commit/89e6172e1bd561128de236ec681b4a41eb9d1dd1))
* add server hardware compare endpoint ([74084cf](https://github.com/AveryClapp/Cache-Explorer/commit/74084cf260f5f4ebf567bb208488f1e7289ce291))
* add stress workload opt-in ([ee21da3](https://github.com/AveryClapp/Cache-Explorer/commit/ee21da3b509a2774afd5d4cee2dd20f304d6283c))
* add verified workload browser ([b7b2080](https://github.com/AveryClapp/Cache-Explorer/commit/b7b2080461f670b73ca5e839cdd4081fb6cb97f1))
* add workload verification command ([7471922](https://github.com/AveryClapp/Cache-Explorer/commit/7471922b4fab85de78681750342e0cdfdd40e23b))
* apply profiles from hardware explorer ([68af755](https://github.com/AveryClapp/Cache-Explorer/commit/68af755ee9ab19e3f8be34967842c60b56d98ec2))
* attach hardware contract to results ([a6a1976](https://github.com/AveryClapp/Cache-Explorer/commit/a6a19764c1f4c916260948815bdc3f26a8762735))
* bound workload variant verification ([e2c023d](https://github.com/AveryClapp/Cache-Explorer/commit/e2c023d8fd28af27cfa1fbd8335fa46ed4284d6d))
* compare hardware profile diffs ([1903979](https://github.com/AveryClapp/Cache-Explorer/commit/1903979ff4fa248b4e64e4b2da49e3247e2b4de2))
* compare hardware run set details ([87dea8d](https://github.com/AveryClapp/Cache-Explorer/commit/87dea8dcb561c4d5b1ddcc1f3204de3686dce25f))
* emit workload benchmark history artifacts ([eb96f39](https://github.com/AveryClapp/Cache-Explorer/commit/eb96f393204c4be86b4adfcebd6ad0f4014f4c7b))
* enrich hardware model metadata ([fe8de36](https://github.com/AveryClapp/Cache-Explorer/commit/fe8de3660583f134e3eb2cfb93b1b74e271335b0))
* expand calibration evidence coverage ([85cf0a1](https://github.com/AveryClapp/Cache-Explorer/commit/85cf0a1f750da100263923c9dc3b1006c9495c2b))
* expand workload catalog toward product gates ([2d6ec99](https://github.com/AveryClapp/Cache-Explorer/commit/2d6ec99eb69f6ce620212901b3b8d8cedb510917))
* export hardware reports ([bbfb706](https://github.com/AveryClapp/Cache-Explorer/commit/bbfb70658940460bcd097af7e0f2ccffe65c0f90))
* expose benchmark workload catalog ([65ace39](https://github.com/AveryClapp/Cache-Explorer/commit/65ace39425b31fd398527e91817aa62ea525506c))
* expose hardware comparison action ([7941d39](https://github.com/AveryClapp/Cache-Explorer/commit/7941d396eb6be968b4b226e9ce5ca5b02327cb8b))
* expose hardware profile catalog ([31fee88](https://github.com/AveryClapp/Cache-Explorer/commit/31fee88185e2e45034b227ff06acef0ab34ab0ea))
* expose sandbox status readiness ([a2c4ed4](https://github.com/AveryClapp/Cache-Explorer/commit/a2c4ed484038292a435d44708f611808f88fcbcc))
* expose share before first run ([e904101](https://github.com/AveryClapp/Cache-Explorer/commit/e90410163fb5ec3a2ecc2c797839e5b3c3d63341))
* guide first-run hardware workflows ([6dfe170](https://github.com/AveryClapp/Cache-Explorer/commit/6dfe170b9150af655e6129e82add27a26ccb97b7))
* hash workload catalog identity ([4905d01](https://github.com/AveryClapp/Cache-Explorer/commit/4905d019c4b0fa707929eea45307c5e195f021c6))
* launch runs from hardware explorer ([f777b78](https://github.com/AveryClapp/Cache-Explorer/commit/f777b78e30acd37c6852cef2dc9ccad38b0de79b))
* let hardware explorer choose run profiles ([bea5ca9](https://github.com/AveryClapp/Cache-Explorer/commit/bea5ca92c4e9f3da9354a125a5d54511b3d4434c))
* make workload catalog searchable ([adcbe05](https://github.com/AveryClapp/Cache-Explorer/commit/adcbe059746a4e698a3578aed42fc15f08d32be4))
* mark verified experiment templates ([70c6e66](https://github.com/AveryClapp/Cache-Explorer/commit/70c6e66b8a4f314d591a52fc4a1ca6619ac27a48))
* normalize shared hardware run sets ([ed42d4e](https://github.com/AveryClapp/Cache-Explorer/commit/ed42d4ed0ee311baaac767452ba2864630e856e9))
* pass simulator options through hardware compare ([6d1a10c](https://github.com/AveryClapp/Cache-Explorer/commit/6d1a10cfd924bebd67b7929f47f1c088bd5efaaa))
* persist hardware run set ([b36e763](https://github.com/AveryClapp/Cache-Explorer/commit/b36e76325ba7579625682c559f6547407e26f96d))
* polish first-run trust flow ([ea3783c](https://github.com/AveryClapp/Cache-Explorer/commit/ea3783c4f25927e55f8cd5d8792273a97af82184))
* polish result trust and accessibility ([828d761](https://github.com/AveryClapp/Cache-Explorer/commit/828d7619264e989d4f6fe9e03ff0d3639cc1727d))
* preserve multi-file projects in share links ([ffc0de6](https://github.com/AveryClapp/Cache-Explorer/commit/ffc0de698279b92c969671cb39745556f207c9da))
* preserve run settings in share links ([8eb56d9](https://github.com/AveryClapp/Cache-Explorer/commit/8eb56d9cfc053277c52ff34c8629bfa5756c14b6))
* print workload run commands ([b5f0db8](https://github.com/AveryClapp/Cache-Explorer/commit/b5f0db893b0ff7edf1f0b49b54bccc4a11e5ab9d))
* rate limit http product routes ([56f30e8](https://github.com/AveryClapp/Cache-Explorer/commit/56f30e8b552cd43e2eaa557451a84c011ffc8b53))
* render workload history reports ([3ea7b98](https://github.com/AveryClapp/Cache-Explorer/commit/3ea7b98120a29db14b8c6db64114b443d571947d))
* run workload source variants as experiments ([81fd9f2](https://github.com/AveryClapp/Cache-Explorer/commit/81fd9f277f9c27e191f99ccaf0069bfd338bd35e))
* sharpen first-run trust cues ([a85a1cc](https://github.com/AveryClapp/Cache-Explorer/commit/a85a1ccddf8dd4fb70e01cf29406860b203c099d))
* show bottlenecks in hardware comparison modal ([9ba0e47](https://github.com/AveryClapp/Cache-Explorer/commit/9ba0e47786763ec7aef798553a3b039c06be52b7))
* show hardware comparison empty states ([c5338d0](https://github.com/AveryClapp/Cache-Explorer/commit/c5338d0735db5fd91b17ced1092b8a691f86e3fa))
* show legacy result fidelity ([3085d68](https://github.com/AveryClapp/Cache-Explorer/commit/3085d68f08bf28b9fc48d2bab144d987f32b46bc))
* show overall experiment winner ([50b73e3](https://github.com/AveryClapp/Cache-Explorer/commit/50b73e3cb8d73e559bc6de71977f1ca81c14e8f3))
* summarize experiment winners ([dbc28ab](https://github.com/AveryClapp/Cache-Explorer/commit/dbc28abceb5ebffed97c82da9f2a3e2575ee585e))
* summarize hardware profile comparisons ([17ed80b](https://github.com/AveryClapp/Cache-Explorer/commit/17ed80b8ed7ac49919518b6ec89afe394d0df192))
* summarize model contract in results ([0d14aad](https://github.com/AveryClapp/Cache-Explorer/commit/0d14aade081e73f78e4966ae3b68cb54f58f9716))
* summarize workload history artifacts ([149e8e0](https://github.com/AveryClapp/Cache-Explorer/commit/149e8e09b4a48b7f49e6b93c0cd9e2c991a46444))
* surface environment status ([3801118](https://github.com/AveryClapp/Cache-Explorer/commit/3801118e1bb459d9dfa49d743d74b13550cc6fda))
* surface hardware bottlenecks in ui ([55c0d10](https://github.com/AveryClapp/Cache-Explorer/commit/55c0d10924fb9254ef6c67d8e66c8f4a63406ae6))
* surface hardware profile trust snapshot ([78cd94d](https://github.com/AveryClapp/Cache-Explorer/commit/78cd94d3d90f2fd7e76ae1690e08c0fa3cdcef8f))
* surface result fidelity in UI ([a93d9d0](https://github.com/AveryClapp/Cache-Explorer/commit/a93d9d0846fcac07db2aac42a9cb7a1455877c55))
* surface shared environment fallbacks ([95ba2d6](https://github.com/AveryClapp/Cache-Explorer/commit/95ba2d6f32f29e36694a1f69ebc962f3a13679d5))
* surface workload history in catalog ([f3bc7ee](https://github.com/AveryClapp/Cache-Explorer/commit/f3bc7ee335a7147b24c177126ce8ada967d0bc03))
* surface workload timeout states ([3256432](https://github.com/AveryClapp/Cache-Explorer/commit/3256432b5b1e2681eaa2aa45e4cf191a1561b40b))
* verify advanced instrumentation workloads ([b42bdd8](https://github.com/AveryClapp/Cache-Explorer/commit/b42bdd8f53bc2382d2e27fd5c614b549dbd04ced))


### Bug Fixes

* align health status contract ([90d4666](https://github.com/AveryClapp/Cache-Explorer/commit/90d466652365292278444f972e7cc67c0a087a64))
* align pintool trace format with cache-sim expectations ([7ccc7de](https://github.com/AveryClapp/Cache-Explorer/commit/7ccc7de8bf519352d1cbc6b83174107a3c626b4d))
* align rate limit error contract ([1c16b4b](https://github.com/AveryClapp/Cache-Explorer/commit/1c16b4b3836c83dd7ae35d985226e0f59b529bbf))
* bound stress workload verification ([2753793](https://github.com/AveryClapp/Cache-Explorer/commit/2753793135b207031c620d18705a96fefb82203b))
* check temp dir in esm health probe ([48c982b](https://github.com/AveryClapp/Cache-Explorer/commit/48c982b29aca1c83ea6bc130fae59b779ec0b47f))
* clamp analysis progress display ([4ed2ada](https://github.com/AveryClapp/Cache-Explorer/commit/4ed2adaedb4905436aeffa3757c73941c61d05f4))
* define legacy css tokens ([24867af](https://github.com/AveryClapp/Cache-Explorer/commit/24867af0536bf769c9f367a4a92472fe8953967e))
* degrade gracefully without database ([2754173](https://github.com/AveryClapp/Cache-Explorer/commit/2754173f88eb45e8644fab3ca494511d8e2af93f))
* dispatch complete release pipeline ([2a629d9](https://github.com/AveryClapp/Cache-Explorer/commit/2a629d912184a7159dd22554e95fc9fcd096367b))
* normalize hardware run set from catalog ([149b2a6](https://github.com/AveryClapp/Cache-Explorer/commit/149b2a6d57c34fa1932ba841f8a89a1e9b61f85d))
* preserve false sharing offsets ([2e6a08a](https://github.com/AveryClapp/Cache-Explorer/commit/2e6a08abdb89886e79951a52fc083f99b26dbdfd))
* recover from closed analysis sockets ([1bddecd](https://github.com/AveryClapp/Cache-Explorer/commit/1bddecd448085de34d322f8509f7151d655ff57a))
* rename [@main](https://github.com/main) call sites as well as definition in Rust IR ([cbcf211](https://github.com/AveryClapp/Cache-Explorer/commit/cbcf211a8714a609b459c84ac274f47133fb6b5a))
* replace broken cargo+RUSTFLAGS std Rust path with IR pipeline ([105deef](https://github.com/AveryClapp/Cache-Explorer/commit/105deefbc0c4b714125266e8934a28d405f882b4))
* restore release readiness ([864c63b](https://github.com/AveryClapp/Cache-Explorer/commit/864c63b44b554ba649e1540da888cda8549f60df))
* restore release readiness ([#77](https://github.com/AveryClapp/Cache-Explorer/issues/77)) ([8748a7c](https://github.com/AveryClapp/Cache-Explorer/commit/8748a7cbac44dbe0a0d827d7aec172182b1c4fb7))
* retain Node 20 server compatibility ([86a1a23](https://github.com/AveryClapp/Cache-Explorer/commit/86a1a23271ac299bd6136c5dce0e65f2bdc72254))
* stabilize analysis progress indicator ([a0d9d0c](https://github.com/AveryClapp/Cache-Explorer/commit/a0d9d0cf11b76925c61486ab3068c25438df991b))
* summarize experiment timing fallback ([1651a28](https://github.com/AveryClapp/Cache-Explorer/commit/1651a28d04f0d3c710bbbbf90dac5a4f498ee4d4))
* surface workload api diagnostics ([adad4f9](https://github.com/AveryClapp/Cache-Explorer/commit/adad4f97a0c0a5a70f8bebc98d7f11debfa00b78))


### Performance Improvements

* lazy load product modals ([1cf0965](https://github.com/AveryClapp/Cache-Explorer/commit/1cf0965939f38875a035010805de2bb1e8364ea6))
* lazy load vim editor mode ([8b9b043](https://github.com/AveryClapp/Cache-Explorer/commit/8b9b04310f97b61c29b9358c48b967c05f45af84))

## [1.6.0](https://github.com/AveryClapp/Cache-Explorer/compare/v1.5.1...v1.6.0) (2026-04-14)


### Features

* fix Zig language support (macOS linking, test infrastructure) ([f8767a2](https://github.com/AveryClapp/Cache-Explorer/commit/f8767a26a5e1e5674a3d860570840a4c950e879b))
* move loop cache to main toolbar as styled toggle button ([9f2f2ca](https://github.com/AveryClapp/Cache-Explorer/commit/9f2f2caef797e2c7ba5b7d8cc15b1443d26c8a20))
* segment caching for repeated loop patterns (--cache-segments) ([5529314](https://github.com/AveryClapp/Cache-Explorer/commit/552931412a4faf90086c0b115e580a208dd843a3))
* selective instrumentation (--instrument-only, --exclude) ([3c21098](https://github.com/AveryClapp/Cache-Explorer/commit/3c210985f333ccf782a8e7ffeccd1cc92bb10016))
* wire --cache-segments flag to web frontend and server ([9644590](https://github.com/AveryClapp/Cache-Explorer/commit/96445901f695b48d95152d55737649519baf1bc8))


### Bug Fixes

* add --cache-segments flag to cache-explore script ([b7d7519](https://github.com/AveryClapp/Cache-Explorer/commit/b7d75190b99a385a55341cac0a70c86140bf1237))
* correct glob matching in selective instrumentation ([0c15f52](https://github.com/AveryClapp/Cache-Explorer/commit/0c15f52ec53fad96dee4c0acbaa045c7c9ae6aa3))

## [1.5.1](https://github.com/AveryClapp/Cache-Explorer/compare/v1.5.0...v1.5.1) (2026-03-11)


### Bug Fixes

* use absolute path for cmake integration test in master runner ([59d935f](https://github.com/AveryClapp/Cache-Explorer/commit/59d935f5422f33e3b5c71c365d38c92522a3b350))
* use CACHE_EXPLORER_CC env var for toolchain compiler on Linux CI ([b837685](https://github.com/AveryClapp/Cache-Explorer/commit/b83768595b372d9831af2438085af1f5addfde7c))
* use CACHE_EXPLORER_CC for find_package test compiler detection ([be6d081](https://github.com/AveryClapp/Cache-Explorer/commit/be6d081595b2acec0b7fa51c0a18d0cc78255429))

## [1.5.0](https://github.com/AveryClapp/Cache-Explorer/compare/v1.4.1...v1.5.0) (2026-03-11)


### Features

* add cmake integration tests and documentation ([c95ea2b](https://github.com/AveryClapp/Cache-Explorer/commit/c95ea2bc95b9cb89cd6214c843b6814908a97128))

## [1.4.1](https://github.com/AveryClapp/Cache-Explorer/compare/v1.4.0...v1.4.1) (2026-02-04)


### Bug Fixes

* remove segment caching ([aecaec2](https://github.com/AveryClapp/Cache-Explorer/commit/aecaec2610d40fbf0d0d3e90940f3c7c8097e1b9))

## [1.4.0](https://github.com/AveryClapp/Cache-Explorer/compare/v1.3.0...v1.4.0) (2026-02-01)


### Features

* add progress bar with real-time event tracking ([ab2b64c](https://github.com/AveryClapp/Cache-Explorer/commit/ab2b64c80129dbf8cf320bab70e0300e8f1a4227))

## [1.3.0](https://github.com/AveryClapp/Cache-Explorer/compare/v1.2.0...v1.3.0) (2026-02-01)


### Features

* performance optimizations - segment caching and I/O pipeline (~19x speedup) ([a3d6005](https://github.com/AveryClapp/Cache-Explorer/commit/a3d6005c47db3ab06faaa20bea4fb90836fb0ec2))

## [1.2.0](https://github.com/AveryClapp/Cache-Explorer/compare/v1.1.0...v1.2.0) (2026-02-01)


### Features

* add Zig language support ([ab980cb](https://github.com/AveryClapp/Cache-Explorer/commit/ab980cb9857a22b624ad74b6738396023e35676f))


### Bug Fixes

* add zig to ProjectFile language type ([b38c60c](https://github.com/AveryClapp/Cache-Explorer/commit/b38c60cd62da49988aee3e312fe73005845b0f4f))

## [1.1.0](https://github.com/AveryClapp/Cache-Explorer/compare/v1.0.1...v1.1.0) (2026-01-31)


### Features

* add automated Docker builds and semantic versioning ([e334eba](https://github.com/AveryClapp/Cache-Explorer/commit/e334ebaef7ba697500f3c3dc4a199ce01f5dcda4))
* add comparison mode for before/after cache analysis ([73ca186](https://github.com/AveryClapp/Cache-Explorer/commit/73ca18679089209fd6c7d6b565a0634599b09fda))
* add comprehensive integration test suite ([9fb85d5](https://github.com/AveryClapp/Cache-Explorer/commit/9fb85d56c21d5dd17e699dcddf815ed91a80514d))


### Bug Fixes

* .mov -&gt; .mp4 ([166c397](https://github.com/AveryClapp/Cache-Explorer/commit/166c3974c4bcaa404fae7743c7a7fbcba414ce2f))
* change release-please to simple type for C++ project ([c6cf34f](https://github.com/AveryClapp/Cache-Explorer/commit/c6cf34fba469a183b6b1c7321243f8738cabb65d))
* **ci:** enforce strict LLVM version consistency across build and test ([02b2e15](https://github.com/AveryClapp/Cache-Explorer/commit/02b2e155ec03c1606db1502c852286a6df75260c))
* **ci:** ensure tests use same LLVM version as pass build ([5025fe1](https://github.com/AveryClapp/Cache-Explorer/commit/5025fe17510e5f75ac5d0716133688f855ace2f1))
* **ci:** install Boost dependency for server build ([8f9f6d7](https://github.com/AveryClapp/Cache-Explorer/commit/8f9f6d71dc1e740de55ba0ea54b4bbad4f7612f5))
* **ci:** update deprecated GitHub Actions and add LLVM pass build ([96af18d](https://github.com/AveryClapp/Cache-Explorer/commit/96af18d9be1ec45a9c111ff3897fe3fe27134312))
* different approach with mp4 video ([1809789](https://github.com/AveryClapp/Cache-Explorer/commit/1809789be19cc1323f71edde7c8ffafb6223ec01))
* docker-compose setup and favicon permissions ([55ce216](https://github.com/AveryClapp/Cache-Explorer/commit/55ce2168ec301428c4e7fb03cfcff719524b43c2))
* github hosted demo video ([3ab3804](https://github.com/AveryClapp/Cache-Explorer/commit/3ab380433ffeba66433c5c24f97450808f5da5fa))
* **llvm-pass:** add missing Module.h include and fix LLVM 20 API ([e2c8d17](https://github.com/AveryClapp/Cache-Explorer/commit/e2c8d175e584dba931b76bfd6ddc5693dc1769ec))
* remove deprecated package-name parameter from release-please ([f39ca2a](https://github.com/AveryClapp/Cache-Explorer/commit/f39ca2af8d2d193b5ed317a5701dfc97ebdb0d28))
* results panel no longer in details component ([00c63c5](https://github.com/AveryClapp/Cache-Explorer/commit/00c63c533042af499e907bb71e79f4d01ea3e53c))
* **tests:** improve error output visibility in integration tests ([9ab4bde](https://github.com/AveryClapp/Cache-Explorer/commit/9ab4bdec849f78b78f62215f11906f531f37a67d))
* **tests:** remove set -e to allow error output to be displayed ([03796c1](https://github.com/AveryClapp/Cache-Explorer/commit/03796c139434266566be67758e574c356281c387))
