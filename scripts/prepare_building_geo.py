# /// script
# requires-python = ">=3.11"
# dependencies = ["osmium>=4", "pyshp>=2.3", "shapely>=2"]
# ///
"""uv run scripts/prepare_building_geo.py [cache directory]

Public inputs only. Derived building database © OpenStreetMap contributors,
ODbL 1.0, https://opendatacommons.org/licenses/odbl/1-0/. District overlay
from 総務省統計局 令和2年国勢調査 町丁・字等別境界データ, processed by RE Info.
"""
from collections import defaultdict
from pathlib import Path
import json
import sys
import urllib.request

import osmium
import shapefile
from shapely import STRtree
from shapely.geometry import shape

root = Path(__file__).resolve().parents[1]
cache = Path(sys.argv[1]) if len(sys.argv) > 1 else root / '.local' / 'building-geo'
cache.mkdir(parents=True, exist_ok=True)


# Reviewed spelling variants, keyed by OSM way and an exact source name.
# A renamed way must be reviewed again before it can inherit an alias. Keep
# every wing and tower designation, including Roman numerals, in the match.
ALIASES = {
    407458881: ('gran-suite hiroo', 'グランスイート広尾'),
    350095250: ('WELLITH ROPPONGI', 'ウェリス六本木', 'WELLITH ROPPONGI (ウェリス六本木)'),
    172665580: ('新橋プラザビル', '新橋プラザビル コアレジデンス'),
    140132700: ('Comforia Minami-Aoyama', 'コンフォリア南青山'),
    227772868: ('朝日フリーディオ大崎', 'フリーディオ大崎'),
    581634089: ('Park Well', 'パークウェルツインズ戸越銀座 弐番館'),
    206612236: ('City Spire 芝公園', 'シティスパイア芝公園'),
    1031626385: ('プライムメゾン新橋タワー', 'プライム新橋タワー'),
    163563434: ('パークハウスオータワー', 'パークハウスオータワー タワー棟'),
    # Explicit main tower only. The complex name is removed in SHARED_NAMES.
    160913112: ('白金タワー', '白金タワー タワー棟'),
    # https://www.tokyu-housing-lease.co.jp/mansion/shinagawa_heartviewtower/outline.html
    582256214: ('Shinagawa HEART', '品川ハートビュータワー'),
    # https://www.moriliving.com/ja/residence/azabudai_gardenplaza/general_info/index.html
    1228802256: ('ガーデンプラザB', '麻布台ヒルズ ガーデンプラザレジデンス',
                 '麻布台ヒルズガーデンプラザレジデンスB棟'),
    # https://www.creavision.co.jp/building/338/
    161726521: ('青葉六本木ビルディング', '青葉六本木レジデンス'),
    1238004248: ('プレミアムキューブ三田', 'PREMIUM CUBE 三田'),
    215743250: ('AVANZARE TAKANAWA', 'アヴァンツァーレ高輪'),
    # OSM alt_name:ja: ニュー新橋ビル.
    # https://www.office-navi.jp/building/02001453/
    24013305: ('NEWしんばしビル', 'ニュー新橋ビル'),
    # https://www.mitsui-chintai.co.jp/rf/tatemono/62377
    60356712: ('クレセント三田', 'クレッセント三田'),
    # https://asuxia.co.jp/outline/37422/
    104112019: ('カテリーナ三田タワースイートイーストアーク', 'カテリーナ三田タワースイートE'),
    104112025: ('Caterina Mita Tower Suite West Arc', 'カテリーナ三田タワースイートウエストアーク'),
    # https://www.axel-home.com/property/2245
    120020131: ('ClearWater芝', 'クリアウォータ芝'),
    # https://www.mitsui-chintai.co.jp/rf/tatemono/65105
    120233936: ('ベイコート芝浦', 'プラティーヌ田町'),
    134923830: ('浜松町スクエア', '浜松町スクエア STUDIO'),
    # https://sumnara.jp/mansion/132560
    139855927: ('ガリシアヒルズ西麻布EAST', 'ガリシアヒルズ西麻布イースト'),
    # https://roomstyle.co.jp/outline/7738/
    140013302: ('南青山 Rise House', '南青山ライズハウス'),
    # https://www.daikyo-anabuki.co.jp/building/TO00042899
    140132791: ('セントラル第1青山', 'セントラル第一青山'),
    140132812: ('セントラル第2青山', 'セントラル第二青山'),
    # https://library.smtrc.jp/mansion/551946.html
    140143308: ('サマリアガーデン南青山', 'サマリヤガーデン南青山'),
    # https://sumikae.ttfuhan.co.jp/database/mansion/570775.html?ext=mdb_bukken_detail
    140151341: ('G.Hハウス', 'GHハウス'),
    # https://www.rnt.co.jp/building/detail/1690/
    140209883: ('NK青山ホームズ', 'ダッシュリビング青山'),
    # https://library.smtrc.jp/mansion/552702.html
    140349309: ('南青山グリ一ンヒルハウス', '南青山グリーンヒルハウス'),
    # https://www.office-navi.jp/building/02016976/
    146371148: ('AXIA Aoyama', 'アクシア青山'),
    # https://library.smtrc.jp/mansion/186930.html
    146411354: ('ORIENT AKASAKA', 'オリエント赤坂'),
    146179287: ('Akasaka The Residence', '赤坂 ザ レジデンス'),
    146605086: ('Park Court Aoyama The Tower', 'パークコート青山ザタワー'),
    # https://www.oasis-estate.jp/building/27682
    147102414: ('東豊エステート', '六本木東豊エステート'),
    # The hotel names share 9-1-7 with the abbreviated OSM name.
    # https://asuxianext.jp/outline/7783/
    147517721: ('赤坂レジデンシャル', '秀和赤坂レジデンシャルホテル', '赤坂レジデンシャルホテル'),
    147517806: ('Park Axis 六本木檜町公園', 'パークアクシス六本木檜町公園'),
    148441879: ('Central Crib Roppongi III', 'セントラルクリブ六本木III'),
    # https://www.mitsui-chintai.co.jp/resident/original/blossomterrace/outline.html
    148449261: ('Blossom Terrace', 'ブロッサムテラス'),
    148441880: ('Central Crib Roppongi II', 'セントラルクリブ六本木II'),
    148788523: ('麻布市兵衛ホームズ', '麻布市兵衛町ホームズ'),
    149712180: ('Park Court Toranomon Atago Tower', 'パークコート虎ノ門愛宕タワー', 'パークコート虎ノ門Atago Tower'),
    149718473: ('愛宕フォレストタワー', '愛宕グリーンヒルズフォレストタワー'),
    # https://www.moriliving.com/ja/residence/hollandhills_rop/location/index.html
    149720700: ('オランダヒルズ森タワー', 'オランダヒルズ森タワーRoP'),
    # The operator reports 31 floors. Use the former name and verified address only.
    # https://www.rnt.co.jp/building/detail/167/
    # https://www.mitsui-chintai.co.jp/resident/original/parkcube_atagoyamatower/outline/
    150861343: ('愛宕山タワー', 'パークキューブ愛宕山タワー'),
    # https://asuxianext.jp/outline/2759/
    150885132: ('Million Tower Toranomon', 'ミリオンタワー虎ノ門'),
    # https://sohonavi.jp/building/detail_02656/
    151354080: ('ルネパルティーネ汐留', 'ルネパルティーレ汐留'),
    # https://kataroku.jp/building/7962/
    151479138: ('コンシェリア浜松町 Master’s Villa', 'コンシェリア浜松町マスターズヴィラ'),
    151479271: ('ホワイトタワー浜松町', 'White Tower Hamamatsucho'),
    155012544: ('City Tower Shinagawa', 'シティタワー品川'),
    # https://library.smtrc.jp/mansion/20631.html
    155509983: ('Sea Fort Tower', 'シーフォートタワー', 'シーフォートスクエアシーフォートタワー'),
    # https://www.mitsui-chintai.co.jp/rf/tatemono/65783
    155509993: ('Cape Tower', '芝浦アイランドケープタワー', 'Shibaura Island Cape Tower',
                'SHIBAURA-ISLAND CAPE TOWER'),
    # https://worldcity-tower.mansion-press.com/outline/
    155509996: ('ワールドシティタワーズ キャピタルタワー', 'ワールドシテイタワーズキャピタルタワー'),
    # https://www.openstreetmap.org/way/155510028
    155510028: ('品川イーストシティタワー', '品川イーストシティータワー'),
    155510033: ('Air Tower', '芝浦アイランドエアタワー'),
    155510052: ('Grove Tower', '芝浦アイランドグローヴタワー', '芝浦アイランドグローブタワー'),
    155510060: ('TOKYO SEA SOUTH Blanc Phare', 'TOKYO SEA SOUTH ブランファーレ', '東京シーサウスブランファーレ'),
    # https://www.kencorp.co.jp/office/properties/136338/
    156295679: ('サンビルディング', 'サンハイム田町'),
    # https://asuxia.co.jp/outline/2726/
    157084612: ('PALACE TAKANAWA', 'パレス高輪'),
    161271960: ('五反田コーポビアネーズ', '五反田コーポビァネーズ'),
    156417797: ('Park Tower Shibaura Bayward Ocean Wing', 'パークタワー芝浦ベイワードオーシャンウイング',
                'パークタワー芝浦ベイワードオーシャンウィング'),
    157514197: ('CITYTOWER高輪', 'シティタワー高輪'),
    # https://www.mitsui-chintai.co.jp/rf/tatemono/6096
    158631086: ('Park Tower Shibaura Bayward Urban Wing', 'パークタワー芝浦ベイワードアーバンウイング',
                'パークタワー芝浦ベイワードアーバンウィング', 'パークタワー芝浦ベイワードアーバンW'),
    # https://www.mitsui-chintai.co.jp/rf/tatemono/61913
    158822484: ('フェイム芝浦インターウェイブ', 'フェイム芝浦インターウェーブ'),
    # https://library.smtrc.jp/mansion/13942.html
    160904167: ('イトーピア白金', 'イトーピア白金ステーションプラザ'),
    161162878: ('South Park Tower', 'ゲートシティ大崎サウスパークタワー'),
    # https://renovefudosan.com/karte/mansions/detail/25410/
    161271966: ('スカイコート・ヴィーダ五反田ウエスト', 'スカイコートヴィーダ五反田WEST'),
    # Both LaSante spellings refer to the former Glen Park G-West.
    # https://www.litera-properties.com/rent/932
    # https://rent.tokyu-housing-lease.co.jp/rent/5000532
    161271968: ('グレンパークG-WEST', 'LaSante五反田 ラサンテ五反田', 'LaSante五反田', 'ラサンテ五反田'),
    # Only the explicitly numbered Yashio building 52 at 5-10-52.
    # https://www.homes.co.jp/archive/b-27278169/
    162938004: ('52号棟', '潮路東ハイツ52号棟', '品川八潮パークタウン 潮路東ハイツ 52号棟'),
    # Only the explicitly numbered Yashio building 57 at 5-10-57.
    # https://www.property-bank.co.jp/bldg1466624134/
    162938017: ('57号棟', '品川八潮パークタウン潮路東ハイツ57号棟'),
    163562829: ('Schinagawa Tower FACE', '品川タワーフェイス'),
    163551911: ('Bureau Shinagawa', 'ウエリスアーバン品川タワー', 'フロンティアレジデンスザタワー品川'),
    172368552: ('Yokoso Rainbow Tower Heights', 'ヨコソーレインボータワーハイツ'),
    185270836: ('Park Tower Shinagawa Bayward', 'パークタワー品川ベイワード'),
    # The current OSM name starts with ツヂィ. Keep the earlier English spelling.
    # https://www.daikyo-anabuki.co.jp/building/TO00060028
    187653056: ('ツヂィタワー大崎ステーションフロント', 'City Tower Osaki Station Front', 'シティタワー大崎',
                'シティタワー大崎ステーションフロント'),
    # West tower only. A separate three-storey podium has the same OSM name.
    # https://library.smtrc.jp/mansion/554927.html
    187653365: ('大崎ウエストシティタワーズW棟', '大崎ウエストシティータワーズウエスト棟'),
    # https://www.31mansion.com/the_parktower_tokyo_south/
    201749097: ('パークタワー東京サウス', 'ザ・パークタワー東京サウス',
                'オーバルコート大崎住宅棟 ザ・パークタワー東京サウス'),
    # https://www.daikyo-anabuki.co.jp/building/TO00040002
    206612463: ('CYNTHIA MITA KEIDAIMAE', 'シンシア三田慶大前'),
    # https://nud-reit.co.jp/ja/portfolio/detail.html?id=0032
    206612493: ('Premier Stage 芝公園Ⅱ', 'プレミアステージ芝公園II'),
    # https://www.yuuki-home.co.jp/rent/504
    208655100: ('アクアシティ芝浦', 'AQUACITY芝浦(アクアシティ芝浦)'),
    # https://www.obayashi.co.jp/works/detail/work_40.html
    147812562: ('住友不動産芝公園タワー', 'ラ・トゥール芝公園II'),
    # https://office.sumitomo-rd.co.jp/building/detail/minato/mita_nishi
    191041470: ('住友不動産東京三田サウスタワー', 'ラ・トゥール三田'),
    # https://www.creavision.co.jp/building/472/
    208926949: ('芝 STUDIO SQUARE', '東通レジデンス芝'),
    # https://www.moriliving.com/ja/residence/sengokuyama/general_info/index.html
    209150030: ('アークヒルズ仙石山森タワー', 'アークヒルズ仙石山森タワー（仙石山レジデンス）',
                'アークヒルズ仙石山レジデンス'),
    215694184: ('THE HILLTOP TOWER', 'ザ・ヒルトップタワー高輪台'),
    # https://www.creavision.co.jp/building/18073/?buy=1
    215700231: ('DIKマンション', 'DIKマンション五反田'),
    # https://roomstyle.co.jp/outline/7609/
    215728047: ('Grace Court Gotenyama', 'グレイスコート御殿山'),
    # https://www.oasis-estate.jp/building/51539
    215743287: ('REGNO PREMIERE TAKANAWA', 'レグノ・プレミア高輪'),
    # https://www.creavision.co.jp/building/1772/?buy=1
    215977476: ('L-Flat Takanawadai', 'L-Flat高輪台'),
    217275679: ('元麻布ヒルズ', '元麻布ヒルズフォレストタワー'),
    # https://www.creavision.co.jp/building/2136/
    217759432: ('L-Flat三田', 'エルフラット三田'),
    218677493: ('ブリリアタワー大崎', 'Brillia Tower 大崎'),
    # https://rf12.jp/building/3683/
    218874083: ("MFPR'コート麻布十番", 'MFPRコート麻布十番'),
    220340918: ('Park Court Roppongi Hill Top', 'パークコート六本木ヒルトップ'),
    220551393: ('BRANZ Higashi Azabu', 'ブランズ東麻布', 'BRANZ 東麻布'),
    # https://www.shinkouzensai.co.jp/mansion_list/mansion_detail/index.php?id=1424
    222771348: ('CRESENT MINAMISHINAGAWA', 'クレッセント南品川'),
    222774982: ('品川シーサイドビュータワー2', '品川シーサイドビュータワーII'),
    # https://ebisu-sales.com/mansion/%E5%A3%B2%E8%B2%B7/7129/
    252127012: ('LIVCITY 田町', 'リヴシティ田町'),
    # https://www.shamaison.com/tokyo/area/13109/15700480/
    264552629: ('プライムメゾン 御殿山ウェスト', 'プライムメゾン御殿山WEST'),
    # https://www.shamaison.com/tokyo/area/13109/15700470/
    264552949: ('プライムメゾン 御殿山 イースト', 'プライムメゾン御殿山EAST'),
    # https://lifullhomes-index.jp/buildings/b-27251587/
    298233359: ('リバーサイドNICハイム五反田', 'リバーサイドニックハイム五反田'),
    # https://www.creavision.co.jp/building/2266/
    320319871: ('CREST FORME　TOGOSHI', 'クレストフォルム戸越'),
    # The former name グランド・ルー戸越銀座 is spelled グラウンド on the 14-storey outline.
    # https://www.rnt.co.jp/room/detail/102516/
    320333757: ('グラウンド・ルー戸越銀座', 'ONE ROOF FLAT TOGOSHI'),
    # https://www.mitsuifudosan.co.jp/corporate/news/2006/0215_02/
    329610779: ('目黒ヒルトップウォーク', 'パークタワー目黒'),
    # The small and full-size イ spelling variants agree on the 2014 building.
    # https://www.openstreetmap.org/way/333411691
    333411691: ('Tokyo Bay City Tower', '東京ベイシティタワー', '東京ベイシテイタワー'),
    # https://www.mitsui-chintai.co.jp/resident/original/the_roppongi_tokyo/outline.html
    # https://kataroku.jp/building/87/
    361549208: ('六本木東京プラザ', 'THE ROPPONGI TOKYO CLUB RESIDENCE',
                'THE ROPPONGI TOKYO SUPERIOR RESIDE', 'THE ROPPONGI TOKYO', 'ザ・六本木東京クラブレジデンス'),
    # https://asuxianext.jp/outline/9729/
    367468133: ('Brillia Oimachi La Vie En Tower', 'Brillia大井町ラヴィアンタワー', 'ブリリア大井町ラヴィアンタワー',
                'Brillia大井町 LA VIE EN TOWER'),
    # https://www.kajima.co.jp/tech/development/real_estate/residence/index2.html
    371543821: ('赤坂Kタワー', '赤坂Kタワー（K-TOWER RESIDENCE）', 'AKASAKA K-TOWER RESIDENCE'),
    # OSM int_name: Nice Urban Kita-Shinagawa, 2-25-8.
    379029554: ('ナイスアーバン北品川', 'NICE URBAN北品川'),
    # https://library.smtrc.jp/mansion/16932.html
    383636462: ('ラ・プラースウエスト', 'ラ・プラースウェスト'),
    387485431: ('Imprest Tower Shibaura Air Residence', 'インプレストタワー芝浦エアレジデンス'),
    # https://www.sumai1.com/buyers/mansion/library/mns_37078/
    387485884: ('PHOENIX芝浦BAYFORT', 'フェニックス芝浦ベイフォート'),
    # https://www.creavision.co.jp/building/1303/
    502561742: ('Saion Sakurazaka', 'サイオン桜坂', 'SAION SAKURAZAKA サイオン桜坂', 'サイオン桜坂 SAION SAKURAZAKA'),
    # https://library.smtrc.jp/mansion/26367.html
    571048550: ('SKY COURT GOTANDA', 'スカイコート五反田'),
    # https://www.roompia.jp/chintai/B404459715/
    584410582: ('Myria Residence Osaki', 'ミリアレジデンス大崎'),
    # https://www.oasis-estate.jp/building/7303
    586631801: ('Hamilton Plaza', 'ハミルトンプラザ'),
    # Meguro Daiichi occupies floors 8–13 of the north residence.
    # https://www.m-standard.co.jp/buildings/7711/
    591371371: ('ブリリアタワーズ目黒ノースレジデンス', '目黒第一マンションズ'),
    # https://www.mitsui-chintai.co.jp/rf/tatemono/72897
    591371373: ('ブリリアタワーズ目黒サウスレジデンス', 'ブリリアタワー目黒サウスレジデンス'),
    # https://ebisu-sales.com/mansion/%E5%A3%B2%E8%B2%B7/2593/
    591465595: ('PALACESTUDIO三田', 'パレステュディオ三田'),
    # https://roomcore.jp/articles/33488/
    591855017: ('Crea Osaki', 'クレア大崎'),
    603955205: ('ParkCube大井町レジデンス', 'パークキューブ大井町レジデンス'),
    # https://www.office-navi.jp/building/02005751/
    607831728: ('東大井第2アーバンハイム', '東大井第二アーバンハイム'),
    # https://www.nippon-reit.com/file/news-965e5277273356c210b154fc799b290d4b20d664.pdf#page=2
    607898648: ('アーバネックス戸越銀座', 'FORESTA戸越銀座'),
    # https://www.start-line.co.jp/build-4404881/
    639207409: ('SKYCOURT品川パークサイドⅢ', 'スカイコート品川パークサイドIII'),
    # https://asuxia.co.jp/outline/26674/
    660683285: ('Hourensou', 'ほうれんそう'),
    # https://www.roompia.jp/chintai/B404571628/
    663056021: ('ブライズ品川南ル・リオン', 'ブライズ品川南Le-lion'),
    # https://library.smtrc.jp/mansion/14448.html
    715062609: ('ファミールグラン西麻布パークアベニュー', 'ファミールグラン西麻布パークアヴェニュー'),
    # https://www.creavision.co.jp/building/4832/
    715062727: ('Castle Motoazabu', 'キャッスル元麻布'),
    822792711: ('ののあおやま民活棟', 'クラス青山'),
    # https://ebisu-fudousan.com/rent/17201/
    849767386: ('Abiti Minamioi II', 'アビティ南大井2'),
    # https://asuxia.co.jp/outline/26013/
    849767387: ('アビティ南大井1', 'アビティ南大井I'),
    865853905: ('東京ポートシティー竹芝レジデンスタワー', '東京ポートシティ竹芝レジデンスタワー'),
    1031574147: ('白金ザ・スカイ（西棟）', '白金ザスカイ西棟', '白金ザスカイWest', '白金ザスカイWest棟'),
    # https://shirokane-sky.com/map/
    1031574148: ('白金ザ・スカイ（東棟）', '白金ザスカイ東棟', '白金ザスカイEast', '白金ザスカイEast棟', '白金ザスカイE', '白金ザスカイE棟',
                 '白金ザスカイEast東棟', '白金ザ・スカイ イースト棟', 'SHIROKANE The SKY E棟'),
    1031580218: ('Wellith Tower Atago Toranomon', 'ウェリスタワー愛宕虎ノ門'),
    1158739443: ('THE RESIDENCE ROPPONGI', 'ザレジデンス六本木'),
    # https://www.mitsubishi-logistics.co.jp/news/assets/pdf/20231002%20news_tphmita.pdf#page=3
    1242102357: ('ザ・パークハウス三田ガーデン　タワー棟', 'ザ・パークハウス三田ガーデン レジデンス&タワー タワー棟',
                 'ザ・パークハウス三田ガーデン(タワー棟)'),
    1301451117: ('Belle Face Shibaura Tower', 'ベルファース芝浦タワー'),
    1578231377: ('パークマンション', '三田ガーデンヒルズパークマンション', '三田ガーデンヒルズパークマンション棟'),
    # https://www.mitsui-chintai.co.jp/resident/original/mitagardenhills/
    1578231378: ('ウエストヒル', '三田ガーデンヒルズウエストヒル', '三田ガーデンヒルズウェストヒル',
                 '三田ガーデンヒルズWest Hill', '三田ガーデンヒルズウエスト'),
    1578231379: ('ノースヒル', '三田ガーデンヒルズノースヒル', '三田ガーデンヒルズNorth Hill',
                 '三田ガーデンヒルズ NORTHヒル'),
    1578231380: ('イーストヒル', '三田ガーデンヒルズイーストヒル', '三田ガーデンヒルズEast Hill'),
    1593279604: ('Royal Parks Shinagawa', 'ロイヤルパークス品川'),
    1593280282: ('Livio Tower Shinagawa', 'リビオタワー品川'),
    1594039753: ('City Tower Toranomon', 'シティタワー虎ノ門'),
}

# The tower directory pin is inside this single residential footprint.
# Require its independently mapped district, building type and height in
# storeys to still match. Do not use a nearby or nearest unnamed building.
TOWERS = {
    147102471: ('港区六本木七丁目', 27, 'マジェスタワー六本木'),
    # https://www.moriliving.com/ja/residence/akasaka_toh/general_info/index.html
    147830769: ('港区赤坂二丁目', 45, '赤坂タワーレジデンス トップオブザヒル',
                '赤坂タワーレジデンス Top of the Hill'),
    149120168: ('港区台場一丁目', 33, 'シーリアお台場三番街4号棟'),
    149718413: ('港区西新橋三丁目', 21, 'パークアクシス御成門'),
    155144013: ('品川区東品川四丁目', 22, 'Brillia Tower 品川シーサイド', 'Brilliaタワー品川シーサイド'),
    155144014: ('品川区東大井一丁目', 26, 'クレストタワー品川シーサイド'),
    162168030: ('港区三田一丁目', 25, 'サンウッド三田パークサイドタワー'),
    163551940: ('港区港南三丁目', 22, 'ラクシア品川ポルトチッタ'),
    176908789: ('港区六本木六丁目', 43, '六本木ヒルズレジデンス B棟'),
    176908794: ('港区六本木六丁目', 43, '六本木ヒルズレジデンス C棟'),
    185722898: ('港区六本木七丁目', 29, 'アトラスタワー六本木'),
    206474981: ('港区麻布十番二丁目', 25, 'アクシア麻布'),
    206475060: ('港区三田一丁目', 36, 'パークコート麻布十番ザタワー'),
    206612430: ('港区芝三丁目', 24, 'パークタワー芝公園'),
    207664267: ('品川区西五反田三丁目', 21, 'クレヴィアタワー目黒不動前'),
    215740627: ('港区白金台二丁目', 34, 'プラウドタワー白金台'),
}

# Individually identified unnamed OSM outlines. Check the original OSM
# attributes and location again on refresh. The flat count here identifies
# the OSM record, not the number of units advertised by the operator.
# district, storeys, start_date, building:flats, point in microdegrees, name
REVIEWED_OUTLINES = {
    # https://cttw-azabu10ban.mansion-press.com/outline/
    'relation/2775139': ('港区三田一丁目', 38, 2009, 501, 35654099, 139740769, 'シティタワー麻布十番'),
    # https://www.mec-h.com/selection/detail/M00466
    119997021: ('港区芝三丁目', 32, 2004, 178, 35651831, 139748073, 'パークハウス芝タワー'),
    # https://www.ntt-uvs.com/rent/test/
    120233261: ('港区芝浦三丁目', 28, 1996, 172, 35643481, 139746391, 'グランパークハイツ'),
}

RELATION_ALIASES = {
    # https://www.tokyo-midtown.com/jp/townmap/
    7828657: ('ミッドタウン・イースト', '東京ミッドタウン・レジデンシィズ'),
    # https://library.smtrc.jp/mansion/1964228.html
    2102189: ('品川Vタワー', '品川Vタワー タワー棟'),
    # Only the satellite wing. The court has a separate footprint.
    # https://www.openstreetmap.org/relation/2868663
    2868663: ('インペリアル南麻布サテライト', 'インペリアル南麻布コートアンドサテライト サテライト棟'),
    # https://www.sumitomo-latour.jp/buildlist/minatoku/latour-shibakoen/
    23094640: ('ファーストビル', 'ラ・トゥール芝公園'),
    # https://library.smtrc.jp/mansion/594374.html
    1942120: ('Azabu Homes', '麻布ホームズ'),
    2954559: ('品川シーサイドビュータワー1', '品川シーサイドビュータワーI'),
    # https://www.mitsui-chintai.co.jp/rf/mansion/ka
    5765933: ('グローバルフロントタワー', 'GLOBAL FRONT TOWER', 'グローバルフロントタワー GLOBAL FRONT TOWER'),
    4240734: ('六本木アークタワーズイースト', 'アークタワーズイースト'),
    4240748: ('六本木アークタワーズウエスト', 'アークタワーズウエスト'),
}

# These complex-wide names occur on just one footprint even though the
# complex contains distinct wings. Retain any wing-specific names on the way.
SHARED_NAMES = {
    104112025: ('カテリーナ三田タワースイート',),
    160913112: ('白金タワー', 'Shirokane Tower'),
    163563434: ('パークハウスオータワー',),
    217275686: ('ドムス元麻布', 'Domusu Motoazabu'),
    373635058: ('東京ツインパークス', 'Tokyo Twin Parks'),
}

# Only these two 47-storey parts identify separate residences. The whole
# complex and the low podium must not supply coordinates for either wing.
# https://www.towermansion-tokyo.com/?page_id=20124
TWIN_WINGS = {
    373032505: ('レフトウイング', 'レフトウィング', 'LEFT WING'),
    373078569: ('ライトウイング', 'ライトウィング', 'RIGHT WING'),
}


def building_names(area):
    names = {s for tag in ('name', 'name:ja', 'name:en', 'alt_name')
             for s in area.tags.get(tag, '').split(';') if s}
    aliases = (ALIASES if area.from_way() else RELATION_ALIASES).get(area.orig_id())
    if aliases and aliases[0] in names:
        names.update(aliases[1:])
    if area.from_way():
        names.difference_update(SHARED_NAMES.get(area.orig_id(), ()))
    return sorted(names)


def download(name, url):
    path = cache / name
    if not path.exists():
        tmp = path.with_suffix('.part')
        urllib.request.urlretrieve(url, tmp)
        tmp.replace(path)
    return str(path)


def districts():
    polygons, names = [], []
    known = json.loads((root / 'data/wardGeo.json').read_text())
    for code in ('13103', '13109'):
        url = ('https://www.e-stat.go.jp/gis/statmap-search/data?dlserveyId=A002005212020'
               f'&code={code}&coordSys=1&format=shape&downloadType=5&datum=2011')
        with shapefile.Reader(download(f'census{code}.zip', url), encoding='cp932') as reader:
            for area in reader.iterShapeRecords():
                ward, town = area.record['CITY_NAME'], area.record['S_NAME']
                if town in known[ward]['centers']:
                    polygons.append(shape(area.shape.__geo_interface__))
                    names.append(ward + town)
    return STRtree(polygons), names


def buildings():
    zones, labels = districts()
    # Only explicitly reviewed objects may acquire a name this way. Do not
    # rerun nearest-neighbour matching when a newer OSM extract is imported.
    outlines = defaultdict(list)
    for review in json.loads((root / 'data/reviewedAddresses.json').read_text()):
        if 'outline' in review:
            outlines[review['way']].append(review)
    pbf = download('Tokyo.osm.pbf', 'https://download.bbbike.org/osm/bbbike/Tokyo/Tokyo.osm.pbf')
    areas = (osmium.FileProcessor(pbf).with_areas(osmium.filter.KeyFilter('building', 'building:part'))
             .with_filter(osmium.filter.EntityFilter(osmium.osm.AREA))
             .with_filter(osmium.filter.KeyFilter('building', 'building:part')))
    print('OSM', areas.header.get('osmosis_replication_timestamp'))
    result = defaultdict(list)
    factory = osmium.geom.GeoJSONFactory()
    for area in areas:
        kind = area.tags.get('building')
        wing = TWIN_WINGS.get(area.orig_id()) if area.from_way() else None
        if wing and (area.tags.get('building:part') != 'yes' or area.tags.get('building:levels') != '47'):
            raise ValueError('Review changed Tokyo Twin Parks tower')
        # Reviewed exceptions to the building type filter.
        exception = area.from_way() and (area.orig_id(), kind) in {
            (215700214, 'hotel'), (1158708210, 'construction'), (147499765, 'house'),
            (1228802256, 'retail')}
        if not wing and not exception and kind not in ('apartments', 'residential', 'yes', 'mixed_use',
                                           'commercial', 'office', 'dormitory'):
            continue
        if area.num_rings()[0] != 1:
            continue
        names = ['東京ツインパークス' + suffix for suffix in wing] if wing else building_names(area)
        # A relation ID and a way ID can have the same numeric value.
        osm_id = area.orig_id() if area.from_way() else f'relation/{area.orig_id()}'
        tower = TOWERS.get(osm_id)
        reviewed = REVIEWED_OUTLINES.get(osm_id)
        if not names and not tower and not reviewed and osm_id not in outlines:
            continue
        building = shape(json.loads(factory.create_multipolygon(area)))
        if not building.is_valid:
            continue
        point = building.centroid
        if not building.contains(point):
            point = building.representative_point()
        matches = zones.query(point, predicate='within')
        if len(matches) != 1:
            continue
        district = labels[matches[0]]
        if wing and (district != '港区東新橋一丁目' or
                     (point.y > 35.6608) != (area.orig_id() == 373032505)):
            raise ValueError('Review changed Tokyo Twin Parks location')
        if osm_id in outlines:
            records = outlines.pop(osm_id)
            verified = {name for r in records for name in r['names']}
            for r in records:
                outline = r['outline']
                lat, lng = outline['center']
                if (district != r['district'] or r['number'] != records[0]['number'] or
                        (names and not verified.intersection(names)) or
                        any(area.tags.get(k) != v for k, v in outline['tags'].items()) or
                        abs(point.y * 1e6 - lat) > 20 or abs(point.x * 1e6 - lng) > 25):
                    raise ValueError(f'Recheck OSM outline {osm_id} before importing')
            names = sorted(verified.union(names))
        elif reviewed:
            ward, floors, year, flats, lat, lng, name = reviewed
            if (kind != 'apartments' or district != ward or (names and name not in names) or
                    area.tags.get('building:levels') != str(floors) or
                    area.tags.get('start_date') != str(year) or
                    area.tags.get('building:flats') != str(flats) or
                    abs(point.y * 1e6 - lat) > 30 or abs(point.x * 1e6 - lng) > 40):
                raise ValueError(f'Review changed residential outline {osm_id}')
            names = names or [name]
        elif not names:
            if (kind not in ('apartments', 'yes') or district != tower[0] or
                    area.tags.get('building:levels') != str(tower[1])):
                continue
            names = sorted(tower[2:])
        row = [osm_id, round(point.y * 1e6), round(point.x * 1e6), names]
        block = area.tags.get('addr:block_number', '').removesuffix('番地')
        house = area.tags.get('addr:housenumber', '')
        if block.isdecimal():
            row.append(f'{block}-{house}' if house.isdecimal() else block)
        result[district].append(row)
    if outlines:
        raise ValueError(f'Review missing OSM outlines: {list(outlines)}')
    return result


if __name__ == '__main__':
    data = buildings()
    if not data or not all(any(k.startswith(ward) for k in data) for ward in ('港区', '品川区')):
        raise SystemExit('Missing target districts')
    print(len(data), 'districts,', sum(map(len, data.values())), 'buildings')
    (root / 'data/buildingGeo.json').write_text(json.dumps(data, ensure_ascii=False, sort_keys=True,
                                                           separators=(',', ':')) + '\n')
