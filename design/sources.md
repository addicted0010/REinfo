# 数据来源与适用范围

初始资料核验于日本时间 2026-12-24。以下网页会更新，链接用于回查来源。个人版分别展示第三方挂牌历史、每日观察、手动补录和机构统计。挂牌能反映可见要价，成交或签约统计反映报告覆盖的交易。数据并非实时更新。

## 1. 公开版与本地数据

初次启动时房源库为空。[示例文件](../examples/listings.json)包含虚构的租售挂牌，可手动导入。下文的第三方历史资料用于说明来源、时间精度和解析方式，未随仓库提供历史档案、自动采集的页面或图片。

HOME’S 不参与每日采集。个人保存的单户 HTML 可通过「导入资料」解析，需保留规范链接和历史表。解析器使用构造样本测试，实际网页结构可能变化。

## 2. 地图与图片署名

- 两种底图均取自日本国土地理院[淡色地図](https://maps.gsi.go.jp/development/ichiran.html)。[手工核对表](../data/geo.json)含 5 个 OpenStreetMap 楼栋点与 5 个根据国土地理院「住居表示住所」[品川区数据](https://saigai.gsi.go.jp/jusho/download/data/13109.zip)整理的近似点。
- [楼栋参考库](../data/buildingGeo.json)由 RE Info 加工自 [© OpenStreetMap contributors](https://www.openstreetmap.org/copyright)，该派生数据库按 [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/) 提供。数据取自 [BBBike Tokyo](https://download.bbbike.org/osm/bbbike/Tokyo/) 2026-12-19 快照，结合[総務省統計局「令和2年国勢調査 町丁・字等別境界データ」](https://www.e-stat.go.jp/gis)确定町丁目，参见 [e-Stat 利用規約](https://www.e-stat.go.jp/terms-of-use)。使用 `uv run scripts/prepare_building_geo.py` 重建，从闭合路径和多面关系中提取有效建筑轮廓，按代表点确定所属町丁目，并补充核对过的名称和别名。名称和轮廓可能不完整，楼栋点不代表入口或房号。東京ツインパークス按 [左翼](https://www.mitsui-chintai.co.jp/rf/tatemono/65701) 和 [右翼](https://www.mitsui-chintai.co.jp/rf/tatemono/72737) 的独立门牌和分栋资料分别关联 OSM 的两座 47 层塔楼轮廓，排除共同裙房及未注明栋别的楼名。
- [番和号参考库](../data/streetGeo.json)由 RE Info 加工自[国土交通省「街区レベル位置参照情報」2025 年版](https://nlftp.mlit.go.jp/isj/)（13103_2025.csv、13109_2025.csv）和[デジタル庁「アドレス・ベース・レジストリ」住居表示‐住居マスター・位置参照拡張](https://dataset.address-br.digital.go.jp/)。参见[国交省使用条款](https://nlftp.mlit.go.jp/isj/agreement.html)和[数字厅使用条款](https://www.digital.go.jp/policies/base_registry_address_tos)。使用 `python3 scripts/prepare_street_geo.py` 重建。街区代表点覆盖品川区和港区，缺失的番可由该番的号级点求均值。号级数据仅覆盖品川区，临街参考点可能对应多栋建筑。两个生成脚本仅读取公开资料，默认缓存到 `.local/`，可传入新缓存目录获取更新数据。
- [分栋核对表](../data/reviewedAddresses.json)逐条记录公开门牌来源。`way` 的数字代表 OSM 闭合路径，`relation/编号` 代表多面关系。带 `parcel` 的记录另附地番依据。`alternate` 只接受该栋已核实的另一种门牌。`userPin` 保存用户明确提供并确认的单栋地点标记，按同一町丁目和 OSM 楼栋编号统一位置，保留楼栋编号用于三维显示和价格分组。单独核对过楼盘或管理方地图的条目记录地图链接和坐标。仅核定门牌的记录用 `addressOnly` 阻止自动匹配模型，按已有的号或番参考点显示。详见[门牌与楼栋分开核对](map-search-limits.md#门牌与楼栋分开核对)。
- 少量无楼名的 OSM 住宅轮廓经逐栋核对后列在 `REVIEWED_OUTLINES`。重建时复查对象类型、町丁目、层数、建年、OSM 户数标签和位置。例如[シティタワー麻布十番](https://cttw-azabu10ban.mansion-press.com/outline/)与[住宅轮廓](https://www.openstreetmap.org/relation/2775139)的街区、38 层和 2009 年相符。公开资料与 OSM 的户数相差一户，户数标签只用来检测数据更新。含内院的楼体取轮廓内代表点。
- 后续逐栋核对的无名 OSM 轮廓记录在分栋核对表的 `outline` 字段中，保留原始标签、微度代表点，以及用于核对的模型或节点编号。重建时检查原对象仍存在，且行政区、标签和位置符合记录。这里的 `outline.model` 仅供交叉核验，地图坐标取 OSM 轮廓内点。顶层 `model` 才表示使用 PLATEAU 坐标。
- [分栋依据](../data/reviewedWings.json)记录各楼栋经核对的 OSM 名称和编号。`byNumber` 表示该门牌独属此栋，`above` 表示其余各栋的最高楼层。例如[白金ザ・スカイ](https://www.m-standard.co.jp/shirokane-the-sky/overview/)东西两栋分别为 45 和 19 层。没有独属门牌或分栋名时，仅可将实际所在楼层高于 19 层且其它信息相符的挂牌定位到东栋。
- [建筑模型索引](../data/plateauGeo.json)由 RE Info 加工自东京都 2025 年度 PLATEAU 3D 都市模型的 [品川区](https://www.geospatial.jp/ckan/dataset/plateau-13109-shinagawa-ku-2025)和[港区](https://www.geospatial.jp/ckan/dataset/plateau-13103-minato-ku-2025) LOD1 建筑，见 [PLATEAU 使用条款第 3 条](https://www.mlit.go.jp/plateau/site-policy/)。运行 `uv run scripts/prepare_plateau_geo.py` 下载固定版本的公开模型到 `.local/plateau` 并重建。按建筑编号去重，取轮廓内的代表点。建筑元数据的调查年份可能早于模型发布年份。港区只保留已核对门牌、楼层和建筑编号的住宅。部分候选通过 [Overture Places](https://docs.overturemaps.org/guides/places/) 的住宅或同址设施在本机筛选。备齐 PLATEAU 瓦片后，运行 [候选脚本](../scripts/prepare_overture_candidates.py) `uv run scripts/prepare_overture_candidates.py`，输出 `.local/overtureCandidates.json`。只作核对线索，另查公开的楼名、门牌、栋别、楼层和竣工年份。已归档坐标从 PLATEAU 轮廓计算，未使用商户或住宅兴趣点坐标作为楼栋坐标。
- [附近参考表](../data/placeReferences.json)由 RE Info 根据三菱地所页面的楼盘参考点及厚生劳动省[医療情報ネット公开数据](https://www.mhlw.go.jp/stf/seisakunitsuite/bunya/kenkou_iryou/iryou/newpage_43373.html)加工，后者使用 2026 年 12 月 1 日版診療所、歯科診療所和薬局的施設票，适用[公共データ利用規約第 1.0 版](https://www.digital.go.jp/resources/open_data/public_data_license_v1.0)。仅在楼名及町丁目一致、门牌无冲突时作门牌或附近参考，设施自报位置可能有误。未保存机构名称、人员或房号。
- [Google Maps](https://developers.google.com/maps/documentation/urls/get-started) 与 [Yahoo!マップ](https://map.yahoo.co.jp/blog/archives/20220218_map_urlspec.html) 提供外部搜索入口。逐栋复核时可用 Google 地点标记辨别同名楼和有分歧的标点。搜索结果列表及地图视野中心不能确认楼址。日常检索只在楼名或可信别名、区町丁目和楼栋身份可核实时，采用 Google 地点页 URL 中的唯一标记坐标。原地点链接和审核依据保存在本机 SQLite 的 `map_search_decisions` 表中。参见 [Google 地图用户条款](https://www.google.com/help/terms_maps/)及 [YOLP 使用条款](https://developer.yahoo.co.jp/webapi/map/)。
- 对地址或分栋有冲突的挂牌，逐条确认后在本机 SQLite 的挂牌详情中保存 `reviewedPoint`。该记录只作用于原楼名和原地址均未变更的这条挂牌。用户手动坐标优先。复核不改写采集地址，也不把单条结论推广到同名楼。统计时分开记录新增坐标点、复用坐标和挂牌覆盖数。
- 可选的本机地址索引由 RE Info 加工自[国税庁法人番号公表サイト（国税庁）](https://www.houjin-bangou.nta.go.jp/download/zenken/)，参见[利用規約](https://www.houjin-bangou.nta.go.jp/riyokiyaku/)。下载同一月份的东京两份 Unicode CSV 压缩包，运行 `python3 scripts/prepare_registry_geo.py 文件01.zip 文件02.zip`。脚本只读本机目录，按町丁目和楼名核对唯一且无冲突的番、号，输出 `.local/registryGeo.json`，不存法人名和房间号。更新目录后可重新生成。
- 可选的本机公寓坐标索引 `.local/propertyPins.json` 按区、町丁目和标准化楼名关联。逐栋核对业主物业地图、楼盘资料、OpenStreetMap、Overture Places、TOWERS.SELECT 或 PLATEAU 的来源与位置。确认标注对应这栋公寓即可采用，无需轮廓。排除地图视野中心、同址商户和无法区分楼栋的小区点。已有楼栋坐标优先。两种地图均标注「公寓地图点」与来源，点击 Google 地图链接可按经纬度查看。
- 可选的本机附近坐标索引 `.local/nearbyGeo.json` 以区、町丁目和标准化楼名匹配，只补充町丁目或街区近似点。楼盘网页的地址交叉结果、单站线索与别称推测均单独标记。该附近索引中的网站仅提供门牌线索，坐标来自门牌点、街区、OSM 或其他注明的数据集。多栋共用名称时，只有轮廓都在同一街区参考点 100 米内、门牌相容才允许采用该街区点。
- [Overture Places](https://docs.overturemaps.org/guides/places/) 2026-12-16.0 的同址设施或仅名称相近的地点只作附近推测。另经核对且明确指向公寓本身的地点可写入本机公寓坐标索引。原始数据按记录标明提供方与许可，包括 Foursquare（Apache-2.0）、Meta、Microsoft、Uberall（CDLA-Permissive-2.0）和 AllThePlaces（CC0-1.0）。本机核对文件保留地点编号和来源。来自 PLATEAU 的附近候选用同番周边的住宅模型与独立楼盘资料、层数和竣工年比对。调查年不作竣工年。附近数据不写入已核验楼栋表，不影响 3D 的「只看楼栋」。
- 可选的塔楼索引取自 [TOWERS.SELECT 东京地图](https://towers.select/tokyo/landprice/)。先重建楼栋参考库以缓存町丁目边界，再以未筛选的本机网页副本运行 `node scripts/prepare_tower_geo.ts tokyo-landprice.html`。仅提取通过边界和楼名检查的塔楼附近点，生成 `.local/towerGeo.json`。两个可选索引都只用于近似定位，原文件和索引均不随前端发布。
- SUUMO 二手房详情页的「周辺環境・地図」仅作该条挂牌的附近位置参考。地图打开时不向第三方提交楼名、门牌或挂牌列表。
- [两区町丁目近似点](../data/wardGeo.json)用于新档案。品川区按国土地理院住居表示地址计算均值，港区取自 [Geolonia Japanese Addresses](https://geolonia.github.io/japanese-addresses/) 的国交省町丁目位置数据，按 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) 使用。塔楼名称、町丁目及层数来自 TOWERS.SELECT。
- [park.jpg](../public/buildings/park.jpg) 展示パークシティ大崎 ザ タワー，作者 Tamall，源自 [Wikimedia Commons 原图](https://commons.wikimedia.org/wiki/File:パークシティ大崎ザ_タワー.jpg)，按 [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) 使用。原文件未修改。
- [west.jpg](../public/buildings/west.jpg) 展示大崎ウエストシティタワーズ，作者 Kentin，源自 [Wikimedia Commons 原图](https://commons.wikimedia.org/wiki/File:Osaki_west_city_towers_2014-2.jpg)，按 [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/) 使用。原文件未修改。

公开外观图用于辨认楼栋，不代表某一户的装修或内部格局。SUUMO 列表中可识别的部分图片会进入本地下载队列，权利仍属原权利人，仅供私人查看。也可添加有权保存的本地图片。

## 3. 市场统计与候选历史来源

「租金样本」仅使用[两区 Kaggle 出租样本](datasets.md)，与每日采集分开。Tracker 挂牌与交易汇总已归档停用。「区域行情」根据本地挂牌汇总数据，也支持可选的 REINS 报告摘录。其余来源为调研结果和未来补充选项，应用暂不直接读取这些网站的 CSV、Excel 或 PDF。

| 来源 | 已核实能得到的内容 | 接入方式与限制 |
|---|---|---|
| 国土交通省 [不動産情報ライブラリ](https://www.reinfolib.mlit.go.jp/realEstatePrices/) | 按季度、区、町、面积、户型、建年等筛选的匿名买卖样本。调查交易价 01 可从 2005 年第 3 季度查起，成约价 02 可从 2021 年查起 | 首选免房产账号的 [CSV 下载](https://www.reinfolib.mlit.go.jp/realEstatePrices/manual/)。[XIT001 接口](https://www.reinfolib.mlit.go.jp/help/apiManual/xit001/) 另需[申请密钥](https://www.reinfolib.mlit.go.jp/api/request/)，首版不依赖它 |
| 东日本不動産流通機構 [REINS 统计库](https://www.reins.or.jp/library/) | 月报有二手公寓成交、新登记、月末库存，年报有分区成交。租赁季报按区区分マンション和アパート | 摘录免登录公开报告。会员房源系统不接入。引用注明来源和自行加工，持续转载需先联系，参见[统计使用说明](https://www.reins.or.jp/library/#use) |
| 国交省 [不动产价格指数](https://www.mlit.go.jp/totikensangyo/totikensangyo_tk5_000085.html) | 房价指数月度序列，可补东京都等大范围的长期走势 | 按官方表格版本导入。指数没有日元单位，不能代替单套估价 |
| [LIFULL HOME’S 市场报告](https://lifull.com/news/49396/) | 2020 年 1 月起的月度 Excel，含地区、户型分组的挂牌价与收到咨询的房源价格等 | 可免费[下载月度表](https://inquiry.homes.co.jp/l/229832/2024-08-09/54zfcr/229832/1723179806h7sKaSZS/marketreport_monthly.xlsx)，优先从报告页核对版本。咨询不代表成交 |
| at home [租赁月报](https://www.athome.co.jp/corporate/news/data/market/chintai-yachin-202611/)与[中古公寓月报](https://www.athome.co.jp/corporate/news/data/market/chuuko-mansion-202611/) | 23 区各面积段招租月费含管理费、共益费等，出售统计是每户平均登记总价 | 先读公开月报交叉核对，不混入逐户报价，也不与成交单价直接相除 |
| 不動産経済研究所 [新建分售公寓](https://www.fudousankeizai.co.jp/mansion) | 按月公布供应和价格概况，[2026 年 11 月例](https://www.fudousankeizai.co.jp/share/mansion/695/gXCkLkV1.pdf)含东京 23 区 | 项目分期、新推户数会改变均价。另存开售与交付信息 |

**国交省首批导入建议**。先选品川区（13109）、中古マンション等，取 2021 年至最新可用季度的 02，再对同范围单独取 01，之后扩至 23 区。两套数据可能覆盖同一买卖，分开显示，不能相加。公开金额和面积有取整，不能反推户号。按[发布时间说明](https://www.reinfolib.mlit.go.jp/realEstatePrices/about/)，2026 年第 3 季度计划于 2027 年 1 月发布，之后还可能补录。重新导入时保留每个版本，同范围同季度只选一个版本参与汇总。标明国土交通省来源及加工方式，遵循[利用规约](https://www.reinfolib.mlit.go.jp/help/termsOfUse/)。

## 4. 门户网站的挂牌信息与接入边界

每日采集品川区和港区的免登录公开列表。时间统一按东京本地观察日记录。来源更新间隔、筛选范围和广告重复都会影响样本量。限速、页数预算和暂停规则见[每日采集](architecture.md#每日采集)。

| 来源与入口示例 | 采集范围 | 口径与局限 |
|---|---|---|
| SUUMO [出租](https://suumo.jp/chintai/tokyo/sc_shinagawa/)和[二手公寓](https://suumo.jp/ms/chuko/tokyo/sc_minato/) | 列表中的报价、公开属性和部分图片。二手公寓和站内优先核对的出租挂牌按批次补查详情页的楼层、朝向、建成年月和图库 | 租金不加管理费。按网站广告或分组识别，无法保证每套房唯一。未自动读取楼栋历史栏目 |
| SUUMO [新建公寓](https://suumo.jp/ms/shinchiku/tokyo/sc_shinagawa/)与[新建独栋](https://suumo.jp/ikkodate/tokyo/sc_minato/) | 两区列表直接采集价格原文、区间、户型、面积、交通与交付时间。公寓按广告和分期分别记录，独栋按广告记录建筑与可见土地面积，跳过纯土地广告 | 同楼可有多条广告，一个分期可含多户。预计价格带的数字仅表示原文标出的档位，报价条数不能当作独立户数。仅在新房追踪中展示 |
| TOWERS.SELECT [出售](https://towers.select/tokyo/shinagawa-ku/sale/)和[出租](https://towers.select/tokyo/minato-ku/rent/) | 塔楼租售列表 | 另记原站信息基准日，可能早于采集日。不同广告的最低价变化不一定是同一广告改价 |
| 三井のリハウス [品川区](https://www.rehouse.co.jp/rent/area/prefecture/13/city/13109/)和[港区](https://www.rehouse.co.jp/rent/area/prefecture/13/city/13103/) | 住宅出租，保存结构化字段 | 月租不含管理费，可识别的管理费另存。只覆盖该中介公开的房源 |

**同户核对的资料范围**　SUUMO 和 TOWERS.SELECT 的出租列表可另取公开的管理费、押金、礼金，三井另取管理费。仅比较共同观察日可读出的金额。缺失不能视作免收。自动比图使用本机已有的户型图和照片，门户未提供、下载未完成或无法识别时，图片证据可能不足。旧页费用补录范围及去重条件见[房源去重](architecture.md#房源去重与新房追踪)。

**免登录与自动化分别核验**。按 [SUUMO 规约第 1 至 3 条](https://cdn.p.recruit.co.jp/terms/suu-t-1003/index.html)和 [robots.txt](https://suumo.jp/robots.txt)，所有用户都适用私人使用、不得妨碍运营等限制，部分结果页、参数和接口有抓取限制。尚未确认全量每日采集许可。HOME’S 同样要核对[规约](https://www.homes.co.jp/kiyaku/)和[路径限制](https://www.homes.co.jp/robots.txt)。住宅网络只决定从哪里发出请求。匿名可见、未列入 robots 禁止项都不能单独证明获得批量使用许可。

三井参见[网站使用说明](https://www.mf-realty.jp/attention/)和[路径限制](https://www.rehouse.co.jp/robots.txt)。遇到拒绝访问或验证要求，停止该域名的请求，不使用登录凭据。当前资料仅限本地个人查看。若要扩大规模或公开展示，需另行确认数据和图片的使用范围。

## 5. 可选的 REINS 报告格式与统计口径

本地文件 `design/reins-sample.json` 不随仓库分发。下表列出根据公益財団法人東日本不動産流通機構公开资料整理的参考范围。共 244 条汇总记录，每份报告保留链接、PDF 实际页序和文件摘要，便于核对修订。各区采用日文原名。

| 分组 | 范围与期数 | 记录数 | 来源 |
|---|---|---:|---|
| annual | 每区及 23 区合计，2023 至 2025 财年，每年 4 月到次年 3 月 | 72 | 年报表 24 [2023](https://www.reins.or.jp/pdf/trend/nmw/NMW_2023/NMW_2023_1_24.pdf#page=2)、[2024](https://www.reins.or.jp/pdf/trend/nmw/NMW_2024/NMW_2024_1_24.pdf#page=2)、[2025](https://www.reins.or.jp/pdf/trend/nmw/NMW_2025_1_24.pdf#page=2) |
| rental | 每区及 23 区合计，2025 Q3 至 2026 Q3，公寓租赁签约 | 120 | 租赁季报 [25 Q3](https://www.reins.or.jp/pdf/trend/sc/sc_202507-09.pdf)、[25 Q4](https://www.reins.or.jp/pdf/trend/sc/sc_202510-12.pdf)、[26 Q1](https://www.reins.or.jp/sc_202601-03.pdf)、[26 Q2](https://www.reins.or.jp/pdf/trend/sc/sc_202604-06.pdf)、[26 Q3](https://www.reins.or.jp/pdf/trend/sc/sc_202607-09.pdf) |
| monthly | 2025-11 至 2026-11，23 区二手公寓成交，城南四区成交、新登记和库存 | 52 | 月报[摘要](https://www.reins.or.jp/pdf/trend/mw/mw_202611_summary.pdf#page=5)与[数据表](https://www.reins.or.jp/pdf/trend/mw/MW_202611data.pdf#page=8)第 8、12、16 页 |

每条数组按单价、报告件数、平均面积（㎡）、平均总价（万日元）排列。出售单价用万日元/㎡，租赁单价用日元/㎡·月，租赁总价为每月租金。每组与 periods 逐项对应，monthly 的四个序列按 reportKeys 顺序对应原表。东京 23 区的月均面积和总价来自各月摘要实际第 4 页，链接在 `reports.tokyo.areaPriceDetails`。13 个月的单价和件数已逐月与总表复核。均值及区合计直接取报告原值，不能用平均总价除平均面积替代原表单价。REINS 提醒 2025 年 1 月起的系统调整可能影响成交登记件数。

**三个验证点**

1. 2026 年 11 月东京 23 区二手公寓成交 1,320 件，121.61 万日元/㎡，同比 −7.1%。城南四区（品川、大田、目黒、世田谷）为 297 件、120.82 万日元/㎡。同期城南新登记 142.69 万日元/㎡，月末库存 5,876 件。它们来自不同的房源集合，差值不能当议价率。
2. 品川区 2025 财年二手公寓成交 1,202 件，单价 154.93 万日元/㎡。该财年止于 2026 年 3 月，不能拿来表示品川区 11 月的现价。
3. 2026 年第二至第三季度，品川区公寓签约月租均值从 13.8 降至 12.9 万日元，平均面积从 32.12 降至 28.44 ㎡，单价从 4,301 升至 4,538 日元/㎡·月。按总价与单价观察会得出不同方向。看家庭住房时需要更接近目标面积的样本。
