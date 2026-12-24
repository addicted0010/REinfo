// Stations in and around the current search area, in route order. See design/rail.md.
// An interchange uses the same key across lines, regardless of which operator an ad mentions.
function line(name: string, color: string, stops: string) {
  return { name, color, stations: stops.split(' ') }
}

export const railLines = [
  line(
    'JR山手線',
    '#75a625',
    '東京 有楽町 新橋 浜松町 田町 高輪ゲートウェイ 品川 大崎 五反田 目黒 恵比寿 渋谷 原宿 代々木 新宿',
  ),
  line('JR京浜東北線', '#1689ba', '東京 有楽町 新橋 浜松町 田町 高輪ゲートウェイ 品川 大井町 大森 蒲田 川崎'),
  line('JR埼京線', '#008469', '新宿 渋谷 恵比寿 大崎 西大井 武蔵小杉'),
  line('JR湘南新宿ライン', '#d34c2a', '新宿 渋谷 恵比寿 大崎 西大井 武蔵小杉'),
  line('JR横須賀線', '#205698', '東京 新橋 品川 西大井 武蔵小杉'),
  line('JR東海道本線', '#dc7b16', '東京 新橋 品川 川崎'),
  line('JR常磐線', '#008878', '東京 新橋 品川'),
  line('東海道新幹線', '#1563a5', '東京 品川 新横浜'),

  line(
    '東京メトロ銀座線',
    '#ec9212',
    '渋谷 表参道 外苑前 青山一丁目 赤坂見附 溜池山王 虎ノ門 新橋 銀座 京橋',
  ),
  line(
    '東京メトロ丸ノ内線',
    '#e5433b',
    '新宿 新宿三丁目 新宿御苑前 四谷三丁目 四ツ谷 赤坂見附 国会議事堂前 霞ケ関 銀座 東京',
  ),
  line(
    '東京メトロ日比谷線',
    '#8b99a3',
    '中目黒 恵比寿 広尾 六本木 神谷町 虎ノ門ヒルズ 霞ケ関 日比谷 銀座 東銀座 築地',
  ),
  line(
    '東京メトロ千代田線',
    '#00a06c',
    '代々木上原 代々木公園 明治神宮前 表参道 乃木坂 赤坂 国会議事堂前 霞ケ関 日比谷 二重橋前',
  ),
  line('東京メトロ有楽町線', '#b59952', '市ケ谷 麹町 永田町 桜田門 有楽町 銀座一丁目 新富町 月島 豊洲'),
  line('東京メトロ半蔵門線', '#8d78b8', '渋谷 表参道 青山一丁目 永田町 半蔵門 九段下'),
  line(
    '東京メトロ南北線',
    '#009789',
    '目黒 白金台 白金高輪 麻布十番 六本木一丁目 溜池山王 永田町 四ツ谷 市ケ谷',
  ),
  line('東京メトロ副都心線', '#975c39', '新宿三丁目 北参道 明治神宮前 渋谷'),

  line('都営浅草線', '#dc586b', '西馬込 馬込 中延 戸越 五反田 高輪台 泉岳寺 三田 大門 新橋 東銀座 宝町'),
  line('都営三田線', '#0078bd', '目黒 白金台 白金高輪 三田 芝公園 御成門 内幸町 日比谷 大手町'),
  line(
    '都営大江戸線',
    '#b63876',
    '月島 勝どき 築地市場 汐留 大門 赤羽橋 麻布十番 六本木 青山一丁目 国立競技場 代々木 新宿',
  ),

  line(
    '東急目黒線',
    '#1286b0',
    '目黒 不動前 武蔵小山 西小山 洗足 大岡山 奥沢 田園調布 多摩川 新丸子 武蔵小杉',
  ),
  line('東急池上線', '#ce6596', '五反田 大崎広小路 戸越銀座 荏原中延 旗の台 長原 洗足池 石川台 雪が谷大塚'),
  line('東急大井町線', '#e58323', '大井町 下神明 戸越公園 中延 荏原町 旗の台 北千束 大岡山 緑が丘 自由が丘'),
  line(
    '東急東横線',
    '#d53a46',
    '渋谷 代官山 中目黒 祐天寺 学芸大学 都立大学 自由が丘 田園調布 多摩川 新丸子 武蔵小杉',
  ),
  line('東急田園都市線', '#079468', '渋谷 池尻大橋 三軒茶屋'),
  line(
    '京急本線',
    '#1595c2',
    '泉岳寺 品川 北品川 新馬場 青物横丁 鮫洲 立会川 大森海岸 平和島 大森町 梅屋敷 京急蒲田',
  ),
  line(
    'りんかい線',
    '#1769ac',
    '新木場 東雲 国際展示場 東京テレポート 天王洲アイル 品川シーサイド 大井町 大崎',
  ),
  line('東京モノレール', '#246db4', '浜松町 天王洲アイル 大井競馬場前 流通センター 昭和島'),
  line(
    'ゆりかもめ',
    '#139fbd',
    '新橋 汐留 竹芝 日の出 芝浦ふ頭 お台場海浜公園 台場 東京国際クルーズターミナル テレコムセンター 青海 東京ビッグサイト 有明 有明テニスの森 市場前 新豊洲 豊洲',
  ),
]

const lineNames = new Map<string, string>()
for (const { name } of railLines) {
  lineNames.set(name, name)
  lineNames.set(name.replace(/^(?:JR|東京メトロ|都営|東急)/, ''), name)
}

const alternativeLines: [string, string[]][] = [
  ['JR京浜東北線', ['京浜東北・根岸線', 'JR京浜東北・根岸線', '京浜東北根岸線', 'JR京浜東北根岸線']],
  [
    'JR湘南新宿ライン',
    ['湘南新宿ライン宇須', '湘南新宿ライン高海', 'JR湘南新宿ライン宇須', 'JR湘南新宿ライン高海'],
  ],
  ['JR東海道本線', ['東海道線', 'JR東海道線']],
  ['JR埼京線', ['相鉄線直通', 'JR相鉄線直通', '埼京線・相鉄線直通']],
  ['東海道新幹線', ['JR東海道新幹線']],
  ['東京メトロ丸ノ内線', ['丸の内線', '東京メトロ丸の内線']],
  ['京急本線', ['京浜急行本線', '京浜急行電鉄本線']],
  ['りんかい線', ['東京臨海高速鉄道', '東京臨海高速鉄道りんかい線']],
  ['東京モノレール', ['東京モノレール羽田空港線', '東京モノレール線']],
  ['ゆりかもめ', ['新交通ゆりかもめ', '東京臨海新交通臨海線']],
]
for (const [key, labels] of alternativeLines) for (const label of labels) lineNames.set(label, key)

export function lineKey(raw: string): string {
  const name = raw.normalize('NFKC').replace(/\s+/g, '').replace(/^jr/i, 'JR')
  const short = name
    .replace(/^都営地下鉄/, '都営')
    .replace(/^地下鉄/, '')
    .replace(/\([^()]*\)$/, '')
  return lineNames.get(short) ?? name
}

const stationNames = new Set(railLines.flatMap(({ stations }) => stations))

// Alternative spellings of existing station names, including the English rental sample.
// Don't equate different stations on the basis of transfer connections or name substrings.
const stationAliases = new Map<string, string>()
const aliasRows = [
  '赤羽橋 Akabanebashi',
  '赤坂 Akasaka',
  '赤坂見附 Akasakamitsuke',
  '青物横丁 Aomonoyokochou Aomonoyokocho',
  '青山一丁目 Aoyamaitchome Aoyamaicchoume 青山1丁目',
  '麻布十番 Azabujuban 麻布10番',
  '大門 Daimon',
  '荏原中延 Ebaranakanobu',
  '荏原町 Ebaramachi',
  '不動前 Fudoumae Fudomae',
  '外苑前 Gaienmae Gaiemmae',
  '五反田 Gotanda',
  '浜松町 Hamamatsucho モノレール浜松町',
  '旗の台 Hatanodai 旗ノ台',
  '日の出 Hinode',
  '広尾 Hiroo',
  '神谷町 Kamiyacho',
  '北品川 Kitashinagawa',
  '目黒 Meguro',
  '三田 Mita',
  '武蔵小山 Musashikoyama',
  '中延 Nakanobu',
  '西小山 Nishikoyama',
  '西大井 Nishioi Nishiooi',
  '乃木坂 Nogizaka',
  '大井町 Oimachi Ooimachi',
  '大森 Omori',
  '大森海岸 Omorikaigan',
  '表参道 Omotesando',
  '御成門 Onarimon',
  '大崎広小路 Osakihirokouji Osakihirokoji',
  '大崎 Osaki Oosaki',
  '六本木 Roppongi',
  '六本木一丁目 Roppongiitchome 六本木1丁目',
  '鮫洲 Samezu',
  '泉岳寺 Sengakuji',
  '芝公園 Shibakouen Shibakoen',
  '芝浦ふ頭 Shibaurafutou Shibaurafuto 芝浦埠頭',
  '下神明 Shimoshinmei',
  '品川シーサイド Shinagawaseaside',
  '品川 Shinagawa',
  '新馬場 Shinbanba Shimbamba Shinbamba',
  '新橋 Shinbashi Shimbashi',
  '汐留 Shiodome',
  '白金高輪 Shirokanetakanawa',
  '白金台 Shirokanedai',
  '立会川 Tachiaigawa',
  '高輪ゲートウェイ Takanawagateway 高輪ゲートウエイ',
  '高輪台 Takanawadai',
  '竹芝 Takeshiba',
  '田町 Tamachi',
  '溜池山王 Tameikesanno',
  '天王洲アイル Tennozuisle Tennozisle 天王州アイル',
  '戸越公園 Togoshikouen Togoshikoen',
  '戸越 Togoshi',
  '戸越銀座 Togoshiginza',
  '虎ノ門ヒルズ Toranomonhills 虎の門ヒルズ',
  '内幸町 Uchisaiwaichou Uchisaiwaicho',
  '霞ケ関 霞ヶ関 霞が関',
  '明治神宮前 明治神宮前〈原宿〉 明治神宮前(原宿)',
  '虎ノ門 虎の門',
  '市ケ谷 市ヶ谷',
  '渋谷 Shibuya',
  '恵比寿 Ebisu',
  '東京 Tokyo',
  '新宿 Shinjuku',
  '原宿 Harajuku',
]
for (const row of aliasRows) {
  const [station, ...names] = row.split(' ')
  for (const name of names) stationAliases.set(name.toLowerCase(), station)
}

export function stationKey(raw: string): string {
  if (!raw) return ''
  if (stationNames.has(raw)) return raw
  const name = raw
    .normalize('NFKC')
    .trim()
    .replace(/(?:\s+station)+$/i, '')
    .replace(/\s+/g, '')
    .replace(/\((?:東京都?|東京メトロ|都営|JR)\)$/, '')
    .replace(/[駅站]$/, '')
  if (stationNames.has(name)) return name
  const token = name
    .toLowerCase()
    .replace(/[\-‐‑–]/g, '')
    .replace(/ō/g, 'o')
    .replace(/ū/g, 'u')
  return stationAliases.get(token) ?? name
}
