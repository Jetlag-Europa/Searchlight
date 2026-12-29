/** Parts of names in the languages of the cities people play in; whole words between spaces. */
const anyOf = (...lists: string[]) =>
  new RegExp(
    lists
      .flatMap((list) => list.split("|"))
      .map((part) => part.trim())
      .filter(Boolean)
      // "\b" only knows Latin letters without accents.
      .map((part) => (/^_.*_$/.test(part) ? `(?<!\\p{L})${part.slice(1, -1)}(?!\\p{L})` : part))
      .join("|"),
    "iu",
  );

interface Names {
  /** Says that it is one. */
  real?: RegExp;
  /** Says that it is something else, unless it is well known or its tags are sure. */
  doubtful?: RegExp;
  /** Says that it is something else, whatever else is known. */
  never?: RegExp;
}

/**
 * What names say about places whose tags say too little, from going through the lists of 36
 * cities. To judge a kind better, add words here. "_word_" is a word by itself.
 */
export const PLACE_NAMES = {
  museum: {
    real: anyOf(
      "mus(e|é|ée|eo|eu) | muz[eé] | müze | múze | μουσε | музе | 박물관 | 미술관 | พิพิธ | bảo tàng | متحف | מוזיאון",
      "博物 | 美術 | 美术 | 資料館 | 記念館 | 紀念館 | 歴史館 | gallery | galer",
    ),
    doubtful: anyOf(
      "_club_ | _shop_ | _store_ | (?<!\\p{L})model (rail|train) | modell?(eisen)?bahn | modelspoor",
    ),
  },
  library: {
    real: anyOf(
      "librar(y|ies) | bib(li|l[ií]) | büche | medi[aá]t | médiat | knihovn | kirjasto | raamat | kütüphan",
      "könyvt | книг | библ | βιβλ | 도서 | 図書 | 图书 | 圖書 | 分館 | 閱覽室 | reading room | branch$ | مكتب | ספרי | ห้องสมุด | thư viện",
    ),
    // Those of schools and hospitals aren't open to everyone.
    doubtful: anyOf(
      "(elementary|primary|middle|high|secondary|senior) (school|&) | ^school library | hospital library",
      "corrections | prison | (?<!hoch)schulb(ibliothek|ücherei) | sekundarschul | escolar | 國小 | 國中 | 高中",
      "小学校 | 中学校 | 高校 | video | (little|street|bench|seed) library",
    ),
  },
  cinema: {
    doubtful: anyOf(
      "video | rental | verleih | stadium | laser | _shop_ | outdoor movie screen | lecture | _vr_",
      "動感 | 立體 | 太空劇場 | 鳥瞰 | 環境劇場",
    ),
  },
  hospital: {
    real: anyOf(
      "hosp | h[oô]pital | kliniek | klinik | spital | ziekenhuis | krankenhaus | ospedale | sjukhus | sykehus",
      "nemocnice | infirmary | szpital | 病院 | 醫院 | 병원 | больниц | госпит | νοσοκομ | hastane | โรงพยาบาล",
      "bệnh viện | مستشفى | בית חולים | sairaala | sanatorio | bolnišnic | bolnica",
    ),
    doubtful: anyOf(
      "out-?patient | consulting | group practice | 診所 | 小児科 | rest home | _clsc_",
      "(health|medical|wellbeing) cent(re|er) | tıp merkezi | gesundheitszentrum | zdravstveni dom",
      "consult(as? extern|ation) | centro de sa[lú]ude? | centro de salud | (de jour|de dia|de día|day hospital)",
    ),
    never: anyOf(
      "動物 | animal | veteri(n|an) | tierklinik | dent(al|aire|ist) | 歯科 | 牙科 | zahn | odont | hospi(ce|z)(?!\\p{L}) | heliport | helipad",
    ),
  },
  park: {
    real: anyOf(
      "park | parc | parque | parco | jard | giardin | garten | gärten | garden | puisto | plantsoen",
      "公園 | 公园 | 緑地 | 御苑 | 공원 | taman | bahçe | koru | сад | парк | πάρκο | สวน | công viên",
      "_common_ | tuin(?!\\p{L})",
    ),
    doubtful: anyOf(
      "museum | musée | 博物 | sarayı | sanctuary | _fort_ | citadel | spielplatz | vorplatz",
    ),
    never: anyOf(
      "parking | car park | parkplatz | hundevers | testanlage | boda boda | proposed | キャンパス | campus",
      "_zoo_ | zoological | high school | kleingart | schrebergart | allotment",
    ),
  },
  theme_park: {
    doubtful: anyOf(
      "教育 | 紀念 | 文化 | 文創 | 水土保持 | 林場 | 森林 | education | forest | 商店街 | shōtengai",
    ),
  },
  golf_course: {
    doubtful: anyOf(
      "driving range | practice | indoor | simulator | mini.?golf | pitch ?(&|and) ?putt | (foot|disc|boeren).?golf",
      "インドア | ゴルフセンター | 練習 | golf (school|cent(er|re)) | découverte",
    ),
  },
  consulate: {
    doubtful: anyOf(
      "_visa_ | residen[cszt] | _mission_ | honor(ary|ar) | honorair | fahri | onorari | honorífic | chamber of",
      "education office | cultural (section|cent(er|re)) | kulturabteilung | centro cultural",
    ),
  },
  airport: {
    real: anyOf(
      "airport | aéro | aero | luchthaven | flughafen | havaliman | lentoasema | lufthavn | flygplats | 空港 | 機場 | 机场",
    ),
    doubtful: anyOf(
      "air (base|force) | airfield | aerodrome | _raf_ | militär | flugplatz | 基地 | heliport | seaplane",
    ),
  },
  water: {
    // Harbours, canals and basins without a shore to stand on, and ponds that only have a number.
    doubtful: anyOf(
      "port of | 港$ | harbou?r | hafen(?!\\p{L}) | haven(?!\\p{L}) | marina | _docks?_ | doca | creek | channel | kanaal | kanal | tocht(?!\\p{L})",
      "_vasca_ | balancing | ^[\\d/]+[a-z]? ?號?塘?$ | storage",
    ),
  },
} satisfies Record<string, Names>;
