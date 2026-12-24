# 东京租金样本与历史归档

2026 年 12 月 24 日（日本时间）核验。「租金样本」只读取 [Kaggle 两区租金摘录](../data/rent-samples.json)。旧版 Tracker 页面与统计已停用，旧数据和组件不随仓库分发。每日挂牌及新房追踪直接读取本地采集库。页面不会在打开时向房产门户或数据集网站发送请求。

## 核实记录（仅首行用于当前租金样本）

| 范围 | 品川区 | 港区 | 核实结果 |
|---|---:|---:|---|
| 2026 年 12 月 GaijinPot 出租样本 | 144 条 | 292 条 | 月租单价中位数分别为 6,031 和 6,527 日元/㎡。按每条月租除以面积后取中位数 |
| 2026 年 12 月 23 日 SUUMO 二手公寓 | 870 条 | 951 条 | 挂牌单价中位数分别约为 151.0 和 208.9 万日元/㎡。共保存 104 个观测日 |
| 同日 SUUMO 新建公寓 | 36 条 | 147 条 | 挂牌单价中位数分别约为 265.4 和 321.3 万日元/㎡。仅采用公布单一售价的住户或户型 |
| 国交省二手公寓等交易汇总，来源标注 2025 年第 3 季度至 2026 年第 2 季度 | 664 笔，25 个町名 | 550 笔，26 个町名 | 四季度合并口径，交易单价中位数分别约为 140.0 和 200.0 万日元/㎡ |

### 租赁明细

[Kaggle 数据页](https://www.kaggle.com/datasets/anindyo237/tokyo-apartment-rental-prices-2026)和[发布元数据](https://www.kaggle.com/api/v1/datasets/view/anindyo237/tokyo-apartment-rental-prices-2026)标注作者 anindyo237，来源为 GaijinPot Apartments，许可标签为 CC0。已免登录下载 [v14 压缩包](https://www.kaggle.com/api/v1/datasets/download/anindyo237/tokyo-apartment-rental-prices-2026?datasetVersionNumber=14)，上传日期为 2026 年 12 月 17 日。作者说明中的 5,386 条与 v14 文件不符，按 CSV 去掉表头实数 5,075 条计算。只保留 `Ward` 为 `Shinagawa-ku` 或 `Minato-ku` 的 436 条，保留 CSV 原行号以便回查。

- 使用原表的区、町名、车站、步行分钟、户型、住宅类型、面积、所在层、总楼层、日元月租、押金及礼金。原表另两列机场和距离未引入。单价由应用计算，金额保留整数日元。缺失值显示为横线，原值 0 保留。
- 两区 436 条中有 432 条标注 Apartment，另有独栋 2 条、服务式公寓 1 条、其他 1 条。月租中位数分别为 151,750 和 242,520 日元。平台侧重在日外国人租房，样本结构与全市场不同。管理费是否包含在租金内没有统一标记。
- 这是单月摘录，没有可靠的楼名、户号、刊登日或链接。即便全行去重后无重复，也无法确认每行对应一套不同住房。样本不参与地图定位和单户调价判断。

## 离线归档 · Tracker 出售报价与历史

[jumkita 的公开仓库](https://github.com/jumkita/suumo-price-tracker)提供第三方整理的 SUUMO 公开报价。[每日降价页](https://jumkita.github.io/suumo-price-tracker/)可直接查看，不用自己先积累几个月。核验时仓库没有标明开放数据许可，作者说明面向个人低频使用。项目仅为私人研究留存两区的换算统计，未复制该项目的程序、图片或逐套原始档案。今后如需对外提供服务，需另行确认使用范围。

- 已核验[历史汇总](https://raw.githubusercontent.com/jumkita/suumo-price-tracker/371b7ceccffcba89400deb54f708806498ad81a5/data/published/market_trend.json)和[新建公寓汇总](https://raw.githubusercontent.com/jumkita/suumo-price-tracker/371b7ceccffcba89400deb54f708806498ad81a5/data/published/new_condo_prices.json)。从各日的 `wards` 取两区 `priced_count`、`median_man`、`mean_man`。原价为万日元/坪，除以 3.305785 换算成万日元/㎡。二手房均值、中位数与样本数沿用作者按日聚合结果。
- 原始汇总覆盖 2026 年 9 月 6 日至 12 月 23 日的 106 次观测。根据作者说明，9 月 6 日和 7 日的楼名采集有误，去重失效，已排除。其余 104 日从 9 月 8 日开始，10 月 22 日、12 月 2 日、12 月 15 日缺数，图表断开。新建公寓只收最新一期。
- 作者按楼名、地址、户型和面积等合并广告，可能把不同楼层合并成最低价。每日样本还有新增、撤下与重登，曲线仅表示当日所见房源的单价分布。
- [当前索引](https://raw.githubusercontent.com/jumkita/suumo-price-tracker/main/data/published/listings_index.json)含第三方追踪 ID、区、楼名、售价、面积、建造年月、步行分钟、户型和 SUUMO 链接。[按日索引示例](https://raw.githubusercontent.com/jumkita/suumo-price-tracker/main/data/published/listings_index_2026-09-08.json)含 ID 和价格映射。[完整日档](https://raw.githubusercontent.com/jumkita/suumo-price-tracker/main/data/published/daily_prices.json)核验时为 2026 年 12 月 23 日、49 个地区共 19,337 条。若逐户复核，应先核对原广告的楼层、户型、面积及地址，不能仅凭 ID 串接历史。

#### jumkita 能补哪些历史

**适合补二手公寓挂牌观察、发现降价线索，单独确认到户的证据不足。** [定时任务](https://github.com/jumkita/suumo-price-tracker/blob/371b7ceccffcba89400deb54f708806498ad81a5/.github/workflows/daily_scrape.yml)计划每日运行，范围含东京 23 区与多摩 26 市，每地最多 50 页。新房另有报价快照，租金、独栋和土地需另找来源。按[固定版本目录](https://github.com/jumkita/suumo-price-tracker/tree/371b7ceccffcba89400deb54f708806498ad81a5/data/published)核实，106 份按日价格索引合计约 36.6 MB，106 份完整日档合计约 1.09 GB。可先查索引，再只取目标日期的日档。

- [当日去重](https://github.com/jumkita/suumo-price-tracker/blob/371b7ceccffcba89400deb54f708806498ad81a5/src/dedupe.py#L45-L115)按标准化楼名、町级地址、基本户型和取到 0.1 ㎡ 的面积保留最低价。[跨日关联](https://github.com/jumkita/suumo-price-tracker/blob/371b7ceccffcba89400deb54f708806498ad81a5/src/property_history.py#L73-L109)还会沿用更早的广告标识。[索引字段](https://github.com/jumkita/suumo-price-tracker/blob/371b7ceccffcba89400deb54f708806498ad81a5/src/ward_stats.py#L24-L40)中的 `listing_id` 可能与当前 URL 的 `nc_` 编号不同。
- 实查 [12 月 23 日索引](https://raw.githubusercontent.com/jumkita/suumo-price-tracker/371b7ceccffcba89400deb54f708806498ad81a5/data/published/listings_index.json)，两种编号不同的有品川区 282/870、港区 307/951。这是关联方式造成的差异，不能据此计算误匹配率。同日[完整档案](https://raw.githubusercontent.com/jumkita/suumo-price-tracker/371b7ceccffcba89400deb54f708806498ad81a5/data/published/daily_prices_2026-12-23.json)中两区仅 25 条楼层字段非空，缺独立房号、朝向和图片字段。
- 回填时应以日档当天的广告 URL 对照本地档案，核对楼栋、面积与户型，单独标记第三方观察。换广告或楼层不明的记录保留为候选，不能据此断定同户降价或成交。仓库未见开放许可，复制代码及对外分发前应核对[GitHub 许可说明](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/licensing-a-repository)及 [SUUMO 规约第 2 条](https://cdn.p.recruit.co.jp/terms/suu-t-1003/index.html)。

### 交易价格与町名

数据出自日本国土交通省[不動産情報ライブラリ](https://www.reinfolib.mlit.go.jp/realEstatePrices/)，由 jumkita [汇总为 JSON](https://raw.githubusercontent.com/jumkita/suumo-price-tracker/371b7ceccffcba89400deb54f708806498ad81a5/data/published/transaction_unit_prices.json)，RE Info 选取品川区和港区并换算单位。原表使用「中古マンション等」的「不動産取引価格情報」。请将它与「成約価格情報」、REINS 成交统计和 SUUMO 挂牌分开阅读，不要叠加笔数。

- **覆盖范围**　源文件覆盖 49 个区市、1,145 个地区、13,592 笔交易。两区共 1,214 笔，51 个町名的笔数分别与所在区的总数一致。15 个町名不足 10 笔，其中 3 个只有 1 笔。小样本的中位数容易受单笔交易左右。
- **时间范围**　[上游生成脚本](https://github.com/jumkita/suumo-price-tracker/blob/371b7ceccffcba89400deb54f708806498ad81a5/scripts/refresh_transaction_prices.py)默认将起止季度写为 2025 年第 3 季度和 2026 年第 2 季度。[汇总代码](https://github.com/jumkita/suumo-price-tracker/blob/371b7ceccffcba89400deb54f708806498ad81a5/src/transaction_prices.py)依赖输入 CSV 先选好日期，并未用起止季度筛选每一行。已核对日期标签与算法，未对上游原始 CSV 逐笔验期。此汇总无法按年或季度拆分，也无法追踪某一户。
- **计算方式**　[上游单价算法](https://github.com/jumkita/suumo-price-tracker/blob/371b7ceccffcba89400deb54f708806498ad81a5/src/unit_price.py)剔除面积小于 10 ㎡、总价非正、价格或面积为空、含「以上」或无法解析的记录。逐笔按「总价（日元）÷ 10,000 ÷（面积（㎡）÷ 3.305785）」计算万日元/坪，保留一位小数。区与町名各自按笔数计算算术平均数和中位数，再保留一位小数。RE Info 对这两项统计各除以 3.305785，转换为万日元/㎡。全区指标直接使用上游分区汇总，不能对各町的中位数再次取中位数代替。
- **比较限制**　交易与挂牌的时间、样本来源、面积和楼龄分布都可能不同。两者的差额不能解释为同一批房源的议价幅度。

## 复现旧版离线归档

以下命令在项目根目录执行，使用临时目录、Python 3 标准库和 Node.js。默认下载已核验的固定版本。更新挂牌与交易汇总时把 `ref` 改成目标 Git 提交号，确保三个 JSON 来自同一次提交。各来源的统计期间仍需分别检查。租赁样本更换版本时需先复核字段、时期和授权，再更新脚本中的版本号与文件摘要。

```sh
set -e
work="$(mktemp -d)"
ref=371b7ceccffcba89400deb54f708806498ad81a5
base="https://raw.githubusercontent.com/jumkita/suumo-price-tracker/$ref/data/published"
curl -fsSL 'https://www.kaggle.com/api/v1/datasets/download/anindyo237/tokyo-apartment-rental-prices-2026?datasetVersionNumber=14' -o "$work/rent.zip"
unzip -p "$work/rent.zip" tokyo_apartment_rent_2026_final.csv > "$work/tokyo_apartment_rent_2026_final.csv"
curl -fsSL "$base/market_trend.json" -o "$work/market_trend.json"
curl -fsSL "$base/new_condo_prices.json" -o "$work/new_condo_prices.json"
curl -fsSL "$base/transaction_unit_prices.json" -o "$work/transaction_unit_prices.json"
python3 scripts/prepare_references.py "$work"
npm run build
```

[清洗脚本](../scripts/prepare_references.py)在校验完成后更新 `data/references.json`，记录四个输入文件的 SHA-256 供核对。该脚本只更新离线归档，即使重新打包也不会修改现役的 `data/rent-samples.json`、房源数据库或每日任务。

## 调查后暂不接入的资料

| 来源 | 实际核验 | 取舍 |
|---|---|---|
| [Hugging Face · jbrazzy/tokyo_rent](https://huggingface.co/datasets/jbrazzy/tokyo_rent) | [CSV](https://huggingface.co/datasets/jbrazzy/tokyo_rent/resolve/e08239cf9fe25a8d12da1744a817ed3437268360/tokyo_model.csv)免登录，900 行。品川区 63 行、港区 45 行，逐列完全去重后仅 7 行、5 行 | 缺可靠观测日期及明确许可，重复率高 |
| [Hugging Face · Haruto0321/tokyo-rent-predictor-data](https://huggingface.co/datasets/Haruto0321/tokyo-rent-predictor-data) | [特征表](https://huggingface.co/datasets/Haruto0321/tokyo-rent-predictor-data/resolve/504a258dd71302e8248ac781eeaa89ec6c55f9f5/data/processed/features.csv)可免登录下载，数据卡标 MIT。实有 39,659 行，交易年份均为 2025，品川区 1,897 行、港区 2,087 行 | 价格字段是买卖交易总额，坐标字段是车站。混作租金、楼栋坐标或独立成交来源会误导 |
| [GitHub · Tokyo Rental Intelligence](https://github.com/PraiZthelord/tokyo-rental-intelligence) | 作者明确仅公布市区町村汇总、模型和边界，未发布原始广告与 ID | 不能补逐户历史 |
| [NII · LIFULL HOME’S 数据集](https://www.nii.ac.jp/dsc/idr/lifull/) | 2015 年 9 月快照及户型、室内照片，2015 年 7 月至 2017 年 6 月月档，2018 年 10 月至 2024 年 3 月刊登期间数据 | 限大学或公共研究机构研究者申请，用于信息学相关学术研究，个人选房项目不适用 |
