/**
 * 門市文宣／POS按鍵申請系統 — 後端（Google Apps Script Web App）
 * 功能：申請案件清單讀取、建立、處理進度更新、文宣品項主檔同步
 *
 * === 設定流程 ===
 * 1) 用 clasp 從本機 push（或直接把本檔貼進 Apps Script 編輯器）。
 * 2) 上方選單先執行一次 setup（會自動建立試算表＋品項主檔，並跳出授權同意請按允許）。
 * 3) 右上「部署 → 新增部署作業 → 網頁應用程式」，執行身分=我、存取權=所有人 → 複製 /exec 網址。
 * 4) 把 /exec 網址貼到前端 HTML 的 API_URL。
 *
 * 試算表「會自動建立」，不必手動建檔或填 ID。之後想知道它在哪，執行一次 showLinks。
 */

// ===== 設定 =====
const CONFIG = {
  API_TOKEN:      'pr_kQ7mZ2xV9tLpA4nBwR8sYcEf',  // ★必須與前端 HTML 的 API_TOKEN 完全一致
  ADMIN_PASSWORD: '',                              // ★管理登入密碼（預設值；可在前端「品項/選項管理→密碼設定」新增多組）
  SHEET_NAME:     'cases',
  CATALOG_SHEET:  'catalog',          // 文宣品項主檔（可直接在試算表編輯）
  ASSET_NAME:     '門市文宣申請系統',  // 自動建立的試算表名稱
  // LINE 推播（選填；前台「LINE 通知設定」填了就用前台的，這裡可留空）
  LINE_TOKEN: '',
  LINE_TO:    '',                     // userId / groupId，多個用逗號分隔；留空 => 改用廣播
  // 通知內容範本（前台可調整）。可代入欄位：
  // {caseNo} 案號 {store} 門市 {region} 區域 {applyDate} 申請日期 {dept} 部門
  // {supervisor} 督導 {phone} 電話 {items} 申請品項摘要 {amount} 預估金額 {link} 連結
  LINE_TEMPLATE:
    '【門市文宣申請通知】\n' +
    '案號：{caseNo}\n' +
    '門市：{store}（{region}）\n' +
    '申請日期：{applyDate}\n' +
    '督導：{supervisor}\n' +
    '申請品項：\n{items}\n' +
    '預估金額：{amount}\n' +
    '連結：{link}',
  LINE_LINK: 'https://johney8590-svg.github.io/promo-apply-web/admin.html'  // {link} 代入值＝管理頁（改用 GitHub Pages）
};

const HEADERS = ['caseNo','applyDate','dept','region','store','supervisor','phone',
                 'items','pos','amount','status','quote','actual','adminNote','createdAt','origItems'];
// origItems＝門市原始送單內容快照，建案時寫入、之後永不改動（管理端編輯只動 items，供對照釐清責任）

// 處理進度文字（對應 status 數字；與前端 STATUS 一致）。3 階段：待處理→設計中→已印刷
// 舊資料的印刷中(2)/已出貨(3)/已完成(4) 一律歸為「已印刷」(2)（見 rowToObj_ 的 clamp）
const STATUS_LABELS = ['待處理','設計中','已印刷'];
const DESIGN_STATUS = 1;    // 轉入此狀態＝自動寄 Email 給相關部門
const PRINTED_STATUS = 2;   // 轉入此狀態＝自動發 LINE 通知申請群組
// 「已印刷」LINE 通知固定範本（發到 LINE 設定的群組/目標）
const PRINTED_LINE_TEMPLATE =
  '【文宣印刷中通知】\n' +
  '案號：{caseNo}\n' +
  '門市：{store}（{region}）\n' +
  '申請品項：\n{items}\n' +
  '設計部報價：{quote}\n' +
  '狀態：已印刷 ✅\n' +
  '連結：{link}';

// 文宣品項主檔初始資料（= Excel「設計清單」分頁）。
// 之後可直接在試算表的 catalog 分頁增刪改，前端下拉會即時同步。
// 欄位：name 品名, baseQty 基準數量, price 設計部基準報價, ship 運費, design 重新設計時程, print 印刷時程, format 預設檔案格式
const CATALOG_SEED = [
  ['告五人-人型立牌-A款','1張',1780,'250起','14工作日','7工作日','電子稿'],
  ['告五人-人型立牌-B款','1張',2260,'250起','14工作日','7工作日','印刷稿'],
  ['X展架海報60X180CM','1張',470,'—','7工作日','5工作日','印刷稿'],
  ['PP海報42x60CM','1張',90,'—','7工作日','5工作日','印刷稿'],
  ['原物料貼紙','1組',390,'—','2工作日','5工作日','印刷稿'],
  ['今日已打烊/開店準備中吊牌','1張',460,'—','不重新設計','7工作日','印刷稿'],
  ['桌上型價目表(中英文) 正面菜單/背面熱量表40X24.5CM','1張',370,'—','7工作日','7工作日','印刷稿'],
  ['掃碼線上點餐牌','1張',66,'—','7工作日','3工作日','印刷稿'],
  ['POS機支付方式貼紙','1張',40,'—','3工作日','3工作日','印刷稿'],
  ['食品安全公告/外帶折5元','1張',80,'—','7工作日','7工作日','印刷稿'],
  ['四邊形紅龍包柱','1組',1560,'—','7工作日','7工作日','印刷稿'],
  ['A5DM(菜單)21X14.85CM 150磅銅板紙','2000張',1220,'100','7工作日','5工作日','印刷稿'],
  ['A4文宣21*29.7CM','1張',90,'貨到付款','7工作日','7工作日','印刷稿'],
  ['活動布條(W)300X(H)80','1條',1730,'—','7工作日','7工作日','印刷稿'],
  ['活動兌換券14.3X6.5CM 150P銅版紙含流水號','1000張',2390,'100','7工作日','20工作日','印刷稿'],
  ['A4營業公告或門店特殊公告','1張',90,'貨到付款','—','—','印刷稿'],
  ['其他(請設計報價)','',0,'—','—','—','印刷稿']
];

// ===== 一次性設定／查詢工具（在編輯器上方選單選擇後按執行）=====
function setup()     { getSpreadsheet_(); getCatalogSheet_(); getSheet_(); showLinks(); }
function showLinks() {
  const ssId = props_().getProperty('SPREADSHEET_ID');
  Logger.log('試算表：' + (ssId ? 'https://docs.google.com/spreadsheets/d/' + ssId : '尚未建立'));
}

// ===== 自動建立／取得 試算表（ID 存在 Script Properties）=====
function props_() { return PropertiesService.getScriptProperties(); }

function getSpreadsheet_() {
  const p = props_();
  const id = p.getProperty('SPREADSHEET_ID');
  if (id) { try { return SpreadsheetApp.openById(id); } catch (e) { /* 被刪了就重建 */ } }
  const ss = SpreadsheetApp.create(CONFIG.ASSET_NAME);
  p.setProperty('SPREADSHEET_ID', ss.getId());
  return ss;
}

// ===== 文宣品項主檔（catalog 分頁，可直接在試算表編輯）=====
function getCatalogSheet_() {
  const ss = getSpreadsheet_();
  let sh = ss.getSheetByName(CONFIG.CATALOG_SHEET);
  if (!sh) sh = ss.insertSheet(CONFIG.CATALOG_SHEET);
  if (sh.getLastRow() === 0) {
    sh.appendRow(['name', 'baseQty', 'price', 'ship', 'design', 'print', 'format', 'hidden']);
    CATALOG_SEED.forEach(r => sh.appendRow(r));
  }
  return sh;
}
function listCatalog_() {
  const sh = getCatalogSheet_();
  const v = sh.getDataRange().getValues();
  if (v.length <= 1) return [];
  return v.slice(1)
    .filter(r => String(r[0] || '').trim() !== '')
    .map(r => ({
      name: String(r[0]), baseQty: String(r[1] == null ? '' : r[1]),
      price: Number(r[2] || 0), ship: String(r[3] == null ? '' : r[3]),
      design: String(r[4] == null ? '' : r[4]), print: String(r[5] == null ? '' : r[5]),
      format: String(r[6] == null ? '' : r[6]),
      hidden: r[7] === true || String(r[7]).toLowerCase() === 'true'  // 第8欄：隱藏旗標（舊資料無此欄＝顯示）
    }));
}
// 管理端批次覆寫主檔（body.catalog = [{name,baseQty,price,ship,design,print,format,hidden}, ...]）
function saveCatalog_(body) {
  const list = (body.catalog || []).filter(c => c && String(c.name || '').trim() !== '');
  const sh = getCatalogSheet_();
  sh.clearContents();
  sh.appendRow(['name', 'baseQty', 'price', 'ship', 'design', 'print', 'format', 'hidden']);
  list.forEach(c => sh.appendRow([
    String(c.name), String(c.baseQty || ''), Number(c.price || 0),
    String(c.ship || ''), String(c.design || ''), String(c.print || ''), String(c.format || ''),
    Boolean(c.hidden)
  ]));
  return { saved: true, count: list.length };
}

// ===== 下拉選項管理（存 Script Properties，全門市共用）=====
function defaultOptions_() {
  return {
    plan:     ['方案A 買一送一(品項先選為買)','方案B 第二杯半價(品項後選為半價)','季節新品A','季節新品B','開學日A','開學日B','其他'],
    option:   ['自費選購','總公司贈送'],
    format:   ['印刷稿','電子稿','給檔'],
    delivery: ['宅配','親送','給檔']
  };
}
function getOptions_() {
  try {
    const v = JSON.parse(props_().getProperty('DROPDOWN_OPTIONS') || 'null');
    if (!v) return defaultOptions_();
    const d = defaultOptions_();
    return {
      plan:     Array.isArray(v.plan)     && v.plan.length     ? v.plan     : d.plan,
      option:   Array.isArray(v.option)   && v.option.length   ? v.option   : d.option,
      format:   Array.isArray(v.format)   && v.format.length   ? v.format   : d.format,
      delivery: Array.isArray(v.delivery) && v.delivery.length ? v.delivery : d.delivery
    };
  } catch (e) { return defaultOptions_(); }
}
function saveOptions_(body) {
  props_().setProperty('DROPDOWN_OPTIONS', JSON.stringify(body.options || {}));
  return { saved: true };
}

// ===== 門市清單（依區域分組；存 Script Properties，全門市共用，可在前端管理頁增刪）=====
// 格式：[[區域,[門市,...]], ...]（與前端 STORE_GROUPS 相同）
const STORE_GROUPS_SEED = [
  ['基隆', ['基隆廟口']],
  ['台北', ['台北大安','台北大巨蛋','台北石牌','台北萬芳','台北西湖','中山南西','信義永吉','信義虎林','信義通化','忠孝敦化','士林捷運','站前南陽']],
  ['新北', ['三重正義','中和南勢角','板橋中正','新店民權','新莊幸福','永和永安市場','汐止中興','林口長庚','蘆洲光華']],
  ['桃園', ['中壢中原','中壢新生','內壢忠孝','桃園中正','桃園藝文','楊梅大成']],
  ['新竹', ['新竹民生','新竹清大','竹北勝利','竹北博愛']],
  ['苗栗', ['苗栗頭份']],
  ['台中', ['台中中科','台中勤美','台中北平','台中大甲','台中大里','台中東山','台中東海','台中豐原','台中逢甲','台中黎明']],
  ['彰化', ['彰化員林','彰化彰基']],
  ['南投', ['南投復興']],
  ['雲林', ['斗六中山']],
  ['嘉義', ['嘉義文化']],
  ['台南', ['台南東寧','台南民生','台南永康']],
  ['高雄', ['高雄巨蛋','高雄瑞隆','高雄美麗島']],
  ['宜蘭', ['宜蘭礁溪','羅東民權']]
];
function getStores_() {
  try {
    const v = JSON.parse(props_().getProperty('STORE_GROUPS') || 'null');
    if (Array.isArray(v) && v.length) return v;
  } catch (e) {}
  return STORE_GROUPS_SEED;
}
function saveStores_(body) {
  // body.sup（選填）＝ {門市:督導} 對照，一併儲存
  if (body.sup && typeof body.sup === 'object') saveStoreSup_(body.sup);
  const list = (body.stores || [])
    .filter(g => Array.isArray(g) && String(g[0] || '').trim() !== '')
    .map(g => [String(g[0]).trim(), (Array.isArray(g[1]) ? g[1] : []).map(s => String(s).trim()).filter(Boolean)]);
  props_().setProperty('STORE_GROUPS', JSON.stringify(list));
  return { saved: true, regions: list.length };
}

// ===== 門市 → 負責督導對照（存 Script Properties: STORE_SUPERVISOR）=====
// 主檔來源＝修繕進度系統（syncStores 同步），也可在管理頁「門市清單管理」直接編輯。
function storeSupMap_() {
  try {
    const v = JSON.parse(props_().getProperty('STORE_SUPERVISOR') || 'null');
    if (v && typeof v === 'object') return v;
  } catch (e) {}
  return {};
}
function saveStoreSup_(map) {
  const out = {};
  Object.keys(map || {}).forEach(k => {
    const name = String(k).trim();
    if (name) out[name] = String(map[k] == null ? '' : map[k]).trim();
  });
  props_().setProperty('STORE_SUPERVISOR', JSON.stringify(out));
  return out;
}
// 門市名稱正規化：修繕系統的門市帶「店」字尾、文宣系統沒有，比對時一律去掉
function normStore_(s) { return String(s == null ? '' : s).trim().replace(/店$/, ''); }
// 查某門市的負責督導（先精準比對，再用去「店」正規化比對；查無回空字串）
function supOf_(store) {
  const map = storeSupMap_();
  if (map[store]) return map[store];
  const n = normStore_(store);
  const hit = Object.keys(map).filter(k => normStore_(k) === n)[0];
  return hit ? map[hit] : '';
}
// 目前所有督導（依門市對照去重排序，供前端 Email 設定列出）
function supervisorList_() {
  const map = storeSupMap_(), seen = {}, out = [];
  Object.keys(map).forEach(k => {
    const v = String(map[k] || '').trim();
    if (v && !seen[v]) { seen[v] = 1; out.push(v); }
  });
  return out.sort();
}
// 督導 → Email（存 Script Properties: SUPERVISOR_EMAILS；一位督導可填多個信箱，逗號分隔）
function supEmailMap_() {
  try {
    const v = JSON.parse(props_().getProperty('SUPERVISOR_EMAILS') || 'null');
    if (v && typeof v === 'object') return v;
  } catch (e) {}
  return {};
}
function saveSupEmails_(map) {
  const out = {};
  Object.keys(map || {}).forEach(k => {
    const name = String(k).trim();
    if (name) out[name] = String(map[k] == null ? '' : map[k]).trim();
  });
  props_().setProperty('SUPERVISOR_EMAILS', JSON.stringify(out));
  return out;
}
// 某門市督導的收件信箱（查不到督導或沒填信箱回空字串）
function supEmailFor_(store) {
  const sup = supOf_(store);
  if (!sup) return '';
  return String(supEmailMap_()[sup] || '').trim();
}
// 門市 → 電話／地址（同步自門店資料表；管理端也可自行覆寫）
function storeInfoMap_(key) {
  try {
    const v = JSON.parse(props_().getProperty(key) || 'null');
    if (v && typeof v === 'object') return v;
  } catch (e) {}
  return {};
}
function saveStoreInfo_(key, map) {
  const out = {};
  Object.keys(map || {}).forEach(k => {
    const name = String(k).trim();
    if (name) out[name] = String(map[k] == null ? '' : map[k]).trim();
  });
  props_().setProperty(key, JSON.stringify(out));
  return out;
}
// 查某門市的電話／地址（比對忽略「店」字尾）
function infoOf_(key, store) {
  const map = storeInfoMap_(key);
  if (map[store]) return map[store];
  const n = normStore_(store);
  const hit = Object.keys(map).filter(k => normStore_(k) === n)[0];
  return hit ? map[hit] : '';
}
// 門市端／管理端共用：門市清單＋督導／電話／地址一次帶回
function storeDir_() {
  return {
    groups: getStores_(), sup: storeSupMap_(),
    phone: storeInfoMap_('STORE_PHONE'), addr: storeInfoMap_('STORE_ADDR'),
    syncAt: props_().getProperty('STORE_SYNC_AT') || ''
  };
}

// ===== 門市／督導主檔＝Google 試算表「門店資料表_UG」（全公司共用，三套系統同一份）=====
// 三套系統（文宣申請／修繕進度／門市物料異常回報）都從這份試算表同步；
// 各系統仍保留前端手動增修的能力，同步時**只新增與更新，永不刪除**手動加的門市。
const MASTER_SHEET = {
  ID:  '1MMsKbGNR1gEnI04TLBpv3SR47bqh5CYrd1RSVwohdT4',   // 門店資料表_UG（Script Property: MASTER_SHEET_ID 可覆寫）
  GID: 1076844819                                        // 門市資料分頁（MASTER_SHEET_GID 可覆寫）
};
// 同步時一併通知的另外兩套系統（帶 noFanout 避免互相呼叫成無限迴圈）
const PEER_SYSTEMS = [
  { name: '修繕進度系統',
    url:  'https://script.google.com/macros/s/AKfycbwF7YapsErRssEKCC_NkcxdlztXaJ_NKLi6LjJ2EvFCxn2U_FmW1I4oCrQ23uqhjcLh5g/exec',
    auth: { adminKey: 'UGfix-7Q2x9' } },
  { name: '門市物料異常回報系統',
    url:  'https://script.google.com/macros/s/AKfycbzyZqkKtYuSuMUv31cAaHC3JZU33Gk8ETYvjWtowQ2pn6EfVMv771_biO2V6kH0lgGf/exec',
    auth: { token: 'gkt00TlVXvaARtTtBthQ9MUechEw' } }
];
function masterSheet_() {
  const p = props_();
  const id  = p.getProperty('MASTER_SHEET_ID')  || MASTER_SHEET.ID;
  const gid = Number(p.getProperty('MASTER_SHEET_GID') || MASTER_SHEET.GID);
  const ss = SpreadsheetApp.openById(id);
  const hit = ss.getSheets().filter(sh => sh.getSheetId() === gid)[0];
  return hit || ss.getSheets()[0];
}
// 讀主檔門市清單 → [{name, sup, region}]
// 同一門市有直營／加盟兩列時只取一筆（督導以有填的那列為準）；標題列自動偵測，欄位順序改了也不會壞。
function masterStores_() {
  const values = masterSheet_().getDataRange().getValues();
  let hr = -1, cStore = -1, cSup = -1, cRegion = -1, cPhone = -1, cAddr = -1;
  for (let i = 0; i < Math.min(values.length, 12); i++) {
    const row = values[i].map(x => String(x == null ? '' : x).replace(/\s/g, ''));
    const si = row.indexOf('門市');
    const pi = row.map(x => x.indexOf('督導') >= 0).indexOf(true);
    if (si >= 0 && pi >= 0) {
      hr = i; cStore = si; cSup = pi; cRegion = row.indexOf('區域');
      // 電話／地址：優先抓「門市電話」「門市店址」，抓不到才退回第一個含關鍵字的欄
      cPhone = row.indexOf('門市電話');
      if (cPhone < 0) cPhone = row.map(x => x.indexOf('電話') >= 0).indexOf(true);
      cAddr = row.indexOf('門市店址');
      if (cAddr < 0) cAddr = row.map(x => x.indexOf('店址') >= 0 || x.indexOf('地址') >= 0).indexOf(true);
      break;
    }
  }
  if (hr < 0) throw new Error('門店資料表找不到「門市」與「督導」欄位（請確認分頁 gid 是否正確）');
  const out = [], idx = {};
  for (let i = hr + 1; i < values.length; i++) {
    const name = String(values[i][cStore] == null ? '' : values[i][cStore]).replace(/\s+/g, ' ').trim();
    if (!name) continue;
    const sup = String(values[i][cSup] == null ? '' : values[i][cSup]).replace(/\s+/g, ' ').trim();
    const region = cRegion >= 0 ? String(values[i][cRegion] == null ? '' : values[i][cRegion]).replace(/\s+/g, ' ').trim() : '';
    const phone = cPhone >= 0 ? String(values[i][cPhone] == null ? '' : values[i][cPhone]).replace(/\s+/g, ' ').trim() : '';
    const addr  = cAddr  >= 0 ? String(values[i][cAddr]  == null ? '' : values[i][cAddr]).replace(/\s+/g, ' ').trim() : '';
    const key = normStore_(name);
    if (idx[key]) {
      if (sup && !idx[key].sup) idx[key].sup = sup;
      if (phone && !idx[key].phone) idx[key].phone = phone;
      if (addr && !idx[key].addr) idx[key].addr = addr;
      continue;
    }
    const rec = { name: name, sup: sup, region: region, phone: phone, addr: addr };
    idx[key] = rec; out.push(rec);
  }
  if (!out.length) throw new Error('門店資料表沒有讀到任何門市');
  return out;
}
// 同步完通知另外兩套系統也各自去主檔同步一次（失敗不影響本系統）
function fanoutSync_() {
  return PEER_SYSTEMS.map(p => {
    try {
      const res = UrlFetchApp.fetch(p.url, {
        method: 'post', contentType: 'application/json',
        payload: JSON.stringify(Object.assign({ action: 'syncStores', noFanout: true }, p.auth)),
        muteHttpExceptions: true
      });
      const j = JSON.parse(res.getContentText());
      const d = j.data || j;
      return { system: p.name, ok: !!j.ok, stores: d.stores || 0,
               added: (d.added || []).length, changed: (d.supervisorChanged || []).length,
               error: j.error || '' };
    } catch (e) { return { system: p.name, ok: false, error: String((e && e.message) || e) }; }
  });
}
// 新門市的區域推測（依名稱關鍵字；猜不到放「未分區」，管理頁可自行調整）
const REGION_KEYS = [
  ['基隆', '基隆'],
  ['台北', '台北'], ['士林', '台北'], ['信義', '台北'], ['忠孝', '台北'], ['站前', '台北'],
  ['中山南西', '台北'], ['中山大直', '台北'], ['北投', '台北'], ['內湖', '台北'], ['文山', '台北'], ['松山', '台北'],
  ['三重', '新北'], ['中和', '新北'], ['板橋', '新北'], ['新店', '新北'], ['新莊', '新北'], ['永和', '新北'],
  ['汐止', '新北'], ['林口', '新北'], ['蘆洲', '新北'], ['土城', '新北'], ['樹林', '新北'], ['泰山', '新北'],
  ['三峽', '新北'], ['淡水', '新北'], ['新北', '新北'],
  ['中壢', '桃園'], ['內壢', '桃園'], ['桃園', '桃園'], ['楊梅', '桃園'], ['龍潭', '桃園'],
  ['南崁', '桃園'], ['平鎮', '桃園'], ['八德', '桃園'],
  ['新竹', '新竹'], ['竹北', '新竹'], ['湖口', '新竹'], ['新豐', '新竹'],
  ['苗栗', '苗栗'], ['頭份', '苗栗'], ['竹南', '苗栗'],
  ['台中', '台中'], ['豐原', '台中'], ['沙鹿', '台中'], ['太平', '台中'], ['大甲', '台中'], ['逢甲', '台中'],
  ['彰化', '彰化'], ['員林', '彰化'],
  ['南投', '南投'], ['草屯', '南投'],
  ['雲林', '雲林'], ['斗六', '雲林'], ['虎尾', '雲林'],
  ['嘉義', '嘉義'],
  ['台南', '台南'], ['永康', '台南'],
  ['高雄', '高雄'], ['鳳山', '高雄'], ['左營', '高雄'],
  ['屏東', '屏東'],
  ['宜蘭', '宜蘭'], ['羅東', '宜蘭'], ['礁溪', '宜蘭'],
  ['花蓮', '花蓮'], ['台東', '台東']
];
function guessRegion_(name) {
  const s = String(name || '');
  const keys = REGION_KEYS.slice().sort((a, b) => b[0].length - a[0].length);
  for (let i = 0; i < keys.length; i++) if (s.indexOf(keys[i][0]) >= 0) return keys[i][1];
  return '未分區';
}
function syncStoresFromMaster_(body) {
  const master = masterStores_();
  const oldGroups = getStores_().map(g => [String(g[0]), (g[1] || []).slice()]);
  const sup = storeSupMap_();
  const phoneMap = storeInfoMap_('STORE_PHONE'), addrMap = storeInfoMap_('STORE_ADDR');
  const nameOf = {}, regionOf = {};        // 正規化門市名 → 目前名稱／目前區域
  oldGroups.forEach(g => g[1].forEach(s2 => { nameOf[normStore_(s2)] = s2; regionOf[normStore_(s2)] = g[0]; }));
  const added = [], changed = [], moved = [], seen = {};
  const groups = [], gIndex = {};          // 依主檔「區域」重建（區域順序＝主檔出現順序）
  function bucket(region) {                // 回傳該區域的門市陣列（不是 group 本身）
    const r = region || '未分區';
    if (!gIndex[r]) { gIndex[r] = [r, []]; groups.push(gIndex[r]); }
    return gIndex[r][1];
  }
  master.forEach(rec => {
    const key = normStore_(rec.name);
    if (!key) return;
    seen[key] = 1;
    let name = nameOf[key];
    if (!name) {                           // 主檔有、文宣沒有 → 新增（沿用文宣不帶「店」的命名慣例）
      name = key; nameOf[key] = name;
      added.push((rec.region || '未分區') + '／' + name);
    } else if (regionOf[key] && regionOf[key] !== (rec.region || '未分區')) {
      moved.push(name + '：' + regionOf[key] + '→' + (rec.region || '未分區'));
    }
    bucket(rec.region).push(name);
    if (rec.sup && sup[name] !== rec.sup) { sup[name] = rec.sup; changed.push(name + '→' + rec.sup); }
    if (rec.phone) phoneMap[name] = rec.phone;
    if (rec.addr)  addrMap[name]  = rec.addr;
  });
  // 手動加的（主檔沒有）門市：維持原本的區域，接在後面，不刪除
  const onlyHere = [];
  oldGroups.forEach(g => g[1].forEach(s2 => {
    const key = normStore_(s2);
    if (seen[key]) return;
    onlyHere.push(s2);
    bucket(g[0]).push(s2);
  }));
  props_().setProperty('STORE_GROUPS', JSON.stringify(groups));
  saveStoreSup_(sup);
  saveStoreInfo_('STORE_PHONE', phoneMap);
  saveStoreInfo_('STORE_ADDR', addrMap);
  props_().setProperty('STORE_SYNC_AT', new Date().toISOString());
  const out = {
    stores: Object.keys(nameOf).length, added: added, supervisorChanged: changed, regionMoved: moved,
    onlyInPromo: onlyHere, at: props_().getProperty('STORE_SYNC_AT')
  };
  // 由前端按鈕觸發時，順便叫另外兩套系統也同步（帶 noFanout 的呼叫不再擴散）
  if (!(body && body.noFanout)) out.peers = fanoutSync_();
  return out;
}
// 編輯器工具：確認「門店資料表_UG」讀得到（印出門市數與前 3 筆）
function checkMasterSheet() {
  const list = masterStores_();
  Logger.log('主檔門市數：' + list.length);
  Logger.log(JSON.stringify(list.slice(0, 3)));
  Logger.log('未指派督導：' + list.filter(r => !r.sup).map(r => r.name).join('、'));
  return list.length;
}
// 每日自動同步：在 Apps Script 編輯器左側「觸發條件」新增 → 函式 dailySyncStores、時間驅動、每日
function dailySyncStores() {
  try { const r = syncStoresFromMaster_({ noFanout: true }); Logger.log('門市同步完成：' + JSON.stringify(r)); }
  catch (e) { Logger.log('門市同步失敗：' + e); }
}

// ===== 管理密碼管理（可設多組；存 Script Properties；預設 fallback = CONFIG.ADMIN_PASSWORD）=====
function getPasswords_() {
  try {
    const list = JSON.parse(props_().getProperty('ADMIN_PASSWORDS') || 'null');
    if (Array.isArray(list) && list.length) return list;
  } catch (e) {}
  return [CONFIG.ADMIN_PASSWORD];
}
function listPasswords_(body) {
  // 只回傳遮罩版（前2碼明文＋其餘以●遮罩），不回傳明文
  return getPasswords_().map(pw => {
    const s = String(pw);
    return s.length <= 2 ? s : s.slice(0, 2) + '●'.repeat(s.length - 2);
  });
}
function addPassword_(body) {
  const pw = String(body.password || '').trim();
  if (!pw) throw new Error('密碼不能為空');
  if (pw.length < 4) throw new Error('密碼長度至少 4 碼');
  const list = getPasswords_();
  if (list.includes(pw)) throw new Error('該密碼已存在');
  list.push(pw);
  props_().setProperty('ADMIN_PASSWORDS', JSON.stringify(list));
  return { added: true, count: list.length };
}
function deletePassword_(body) {
  const pw = String(body.password || '').trim();
  const list = getPasswords_().filter(p => p !== pw);
  if (!list.length) throw new Error('至少保留一組密碼');
  props_().setProperty('ADMIN_PASSWORDS', JSON.stringify(list));
  return { deleted: true, count: list.length };
}

// ===== 申請欄位設定（依品項控制門市端表單顯示哪些欄位；存 Script Properties，全門市共用）=====
function getFieldConfig_() {
  try { return JSON.parse(props_().getProperty('FIELD_CONFIG') || '{}'); } catch (e) { return {}; }
}
function saveFieldConfig_(body) {
  props_().setProperty('FIELD_CONFIG', JSON.stringify(body.fieldConfig || {}));
  return { saved: true };
}

// ===== 附件（門市上傳圖檔／電子簽名）=====
// 圖檔改存 Google Drive（不再塞 base64 進儲存格，故可保留清晰畫質、支援多張）。
// attachments 分頁一列一張，第 4 欄 ref＝Drive fileId（新）或 data:base64（舊，相容檢視）。
const ATTACH_SHEET = 'attachments';
const ATTACH_FOLDER_NAME = '門市文宣申請系統_附件';
function getAttachSheet_() {
  const ss = getSpreadsheet_();
  let sh = ss.getSheetByName(ATTACH_SHEET);
  if (!sh) { sh = ss.insertSheet(ATTACH_SHEET); sh.appendRow(['caseNo', 'kind', 'idx', 'ref', 'createdAt']); }
  if (sh.getLastRow() === 0) sh.appendRow(['caseNo', 'kind', 'idx', 'ref', 'createdAt']);
  return sh;
}
// 附件專用 Drive 資料夾（ID 存 Script Properties）
function getAttachFolder_() {
  const p = props_();
  const id = p.getProperty('ATTACH_FOLDER_ID');
  if (id) { try { return DriveApp.getFolderById(id); } catch (e) {} }
  const folder = DriveApp.createFolder(ATTACH_FOLDER_NAME);
  p.setProperty('ATTACH_FOLDER_ID', folder.getId());
  return folder;
}
// 把 data URL 圖檔寫進 Drive，回傳 fileId（設為「知道連結可檢視」以便前端 <img> 顯示）
function saveImageToDrive_(caseNo, kind, idx, dataUrl) {
  const m = /^data:([^;]+);base64,([\s\S]*)$/.exec(String(dataUrl));
  if (!m) return '';
  const name = caseNo + '_' + kind + idx + '_' + Utilities.getUuid().slice(0, 8);
  const blob = Utilities.newBlob(Utilities.base64Decode(m[2]), m[1], name);
  const file = getAttachFolder_().createFile(blob);
  try { file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW); } catch (e) {}
  return file.getId();
}
function saveAttachment_(caseNo, kind, idx, dataUrl) {
  if (!dataUrl || !/^data:/.test(String(dataUrl))) return '';
  const fileId = saveImageToDrive_(caseNo, kind, idx, dataUrl);
  if (!fileId) return '';
  getAttachSheet_().appendRow([caseNo, kind, idx, fileId, new Date().toISOString()]);
  return fileId;
}
// 取某案件的所有附件（管理端案件詳情用）；新格式回傳 Drive 檢視/縮圖網址，舊格式回傳 base64
function getAttachments_(body) {
  const sh = getAttachSheet_();
  const v = sh.getDataRange().getValues();
  const out = [];
  for (let i = 1; i < v.length; i++) {
    if (String(v[i][0]) === String(body.caseNo)) {
      const ref = String(v[i][3] || '');
      const att = { kind: String(v[i][1]), idx: Number(v[i][2] || 0), ref: ref };
      if (/^data:/.test(ref)) { att.dataUrl = ref; }                                   // 舊格式 base64
      else {
        att.fileId = ref;
        att.url  = 'https://drive.google.com/thumbnail?id=' + ref + '&sz=w1600';       // 顯示用（清晰）
        att.full = 'https://drive.google.com/file/d/' + ref + '/view';                 // 放大／原圖
      }
      out.push(att);
    }
  }
  return out;
}
// 管理端新增附件到某案件
function addAttachment_(body) {
  const fileId = saveAttachment_(body.caseNo, body.kind || 'item', Number(body.idx || 0), body.dataUrl);
  if (!fileId) throw new Error('附件格式錯誤（需為圖片）');
  return { added: true, fileId: fileId };
}
// 管理端刪除某附件（body.ref＝fileId 或舊 base64）
function deleteAttachment_(body) {
  const ref = String(body.ref || '');
  if (!ref) throw new Error('缺少附件識別');
  const sh = getAttachSheet_();
  const v = sh.getDataRange().getValues();
  let removed = 0;
  for (let i = v.length - 1; i >= 1; i--) {
    if (String(v[i][0]) === String(body.caseNo) && String(v[i][3]) === ref) { sh.deleteRow(i + 1); removed++; }
  }
  if (removed && !/^data:/.test(ref)) { try { DriveApp.getFileById(ref).setTrashed(true); } catch (e) {} }
  return { deleted: removed };
}

// ===== 處理進度歷程（每次狀態變更記一筆：caseNo / status / label / 時間）=====
const HISTORY_SHEET = 'history';
function getHistorySheet_() {
  const ss = getSpreadsheet_();
  let sh = ss.getSheetByName(HISTORY_SHEET);
  if (!sh) { sh = ss.insertSheet(HISTORY_SHEET); sh.appendRow(['caseNo', 'status', 'label', 'at']); }
  if (sh.getLastRow() === 0) sh.appendRow(['caseNo', 'status', 'label', 'at']);
  return sh;
}
function appendHistory_(caseNo, status) {
  const s = Math.min(Number(status || 0), 2);
  getHistorySheet_().appendRow([caseNo, s, STATUS_LABELS[s] || '', new Date().toISOString()]);
}
// 記一筆「非狀態」的備註歷程（status=-1），例如申請內容被修改；前端以灰色註記顯示
function appendHistoryNote_(caseNo, note) {
  getHistorySheet_().appendRow([caseNo, -1, String(note || ''), new Date().toISOString()]);
}
// 取某案件的進度歷程（依時間舊→新）
function getHistory_(body) {
  const sh = getHistorySheet_();
  const v = sh.getDataRange().getValues();
  const out = [];
  for (let i = 1; i < v.length; i++) {
    if (String(v[i][0]) === String(body.caseNo)) {
      out.push({ status: Number(v[i][1] || 0), label: String(v[i][2] || ''), at: String(v[i][3] || '') });
    }
  }
  out.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  return out;
}

// ===== 入口 =====
function doGet() {
  return json_({ ok: true, data: { service: 'promo-apply', time: new Date().toISOString() } });
}

function doPost(e) {
  try {
    const body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    // LINE webhook 呼叫：帶 events 陣列、沒有我們的 token。擷取 groupId/userId 並回覆到聊天室。
    if (Array.isArray(body.events)) { handleWebhook_(body.events); return json_({ ok: true }); }
    if (body.token !== CONFIG.API_TOKEN) return json_({ ok: false, error: '未授權' });
    // ⚠ 管理密碼已依使用者要求「移除」：管理動作只需 API_TOKEN，不再驗證 adminPass。
    //    註：admin.html 在公開網址上，等於任何人皆可讀取/修改/刪除全部資料（含電話、匯款明細）。
    //    要恢復密碼保護：把下面這段解除註解即可。
    // const adminActions = ['list', 'update', 'delete', 'saveCatalog', 'saveLine', 'pushTest', 'capturedIds', 'saveFieldConfig', 'saveOptions', 'listPasswords', 'addPassword', 'deletePassword', 'getAttachments', 'getEmail', 'saveEmail', 'emailTest', 'caseHistory', 'saveStores', 'getLine'];
    // if (adminActions.indexOf(body.action) >= 0 && !getPasswords_().includes(body.adminPass)) {
    //   return json_({ ok: false, error: '管理密碼錯誤' });
    // }
    switch (body.action) {
      case 'list':            return json_({ ok: true, data: listCases_() });
      case 'listMine':        return json_({ ok: true, data: listMine_(body) });      // 門市端「我的案件」
      case 'submitStatus':    return json_({ ok: true, data: submitStatus_(body) });  // 門市送出後確認是否已建立
      case 'create':          return json_({ ok: true, data: createCase_(body) });
      case 'update':          return json_({ ok: true, data: updateCase_(body) });
      case 'delete':          return json_({ ok: true, data: deleteCase_(body) });  // 管理端刪除案件
      case 'catalog':         return json_({ ok: true, data: listCatalog_() });    // 門市端載入下拉用
      case 'saveCatalog':     return json_({ ok: true, data: saveCatalog_(body) }); // 管理端批次覆寫主檔
      case 'fieldConfig':     return json_({ ok: true, data: getFieldConfig_() });   // 門市端載入「申請欄位設定」
      case 'saveFieldConfig': return json_({ ok: true, data: saveFieldConfig_(body) }); // 管理端存欄位設定
      case 'options':         return json_({ ok: true, data: getOptions_() });          // 門市端載入下拉選項
      case 'saveOptions':     return json_({ ok: true, data: saveOptions_(body) });     // 管理端存下拉選項
      case 'stores':          return json_({ ok: true, data: getStores_() });           // 門市端載入門市清單
      case 'saveStores':      return json_({ ok: true, data: saveStores_(body) });      // 管理端存門市清單（含督導對照）
      case 'storeDir':        return json_({ ok: true, data: storeDir_() });            // 門市清單＋門市→督導對照
      case 'syncStores':      return json_({ ok: true, data: syncStoresFromMaster_(body) });// 從門店資料表同步門市／督導
      case 'listPasswords':   return json_({ ok: true, data: listPasswords_(body) });   // 管理端取密碼清單（遮罩）
      case 'addPassword':     return json_({ ok: true, data: addPassword_(body) });     // 管理端新增密碼
      case 'deletePassword':  return json_({ ok: true, data: deletePassword_(body) });  // 管理端刪除密碼
      case 'getLine':         return json_({ ok: true, data: getLine_() });          // 管理端載入 LINE 設定（不含 token）
      case 'saveLine':        return json_({ ok: true, data: saveLine_(body) });     // 管理端存 LINE 設定（全門市共用）
      case 'pushTest':        return json_({ ok: true, data: pushTest_(body) });     // 發送測試廣播
      case 'pushGroupTest':   return json_({ ok: true, data: pushGroupTest_(body) });// 測試推播（與實際通知同路徑：有設目標就發到群組）
      case 'getEmail':        return json_({ ok: true, data: getEmailCfg_() });      // 管理端載入 Email 通知設定
      case 'saveEmail':       return json_({ ok: true, data: saveEmail_(body) });    // 管理端存 Email 通知設定
      case 'emailTest':       return json_({ ok: true, data: emailTest_(body) });    // 管理端發送測試信
      case 'capturedIds':     return json_({ ok: true, data: getCapturedIds_() });   // 查 webhook 擷取到的 group/user ID
      case 'getAttachments':  return json_({ ok: true, data: getAttachments_(body) }); // 取案件附件（圖檔/簽名）
      case 'addAttachment':   return json_({ ok: true, data: addAttachment_(body) });   // 管理端新增附件
      case 'deleteAttachment':return json_({ ok: true, data: deleteAttachment_(body) });// 管理端刪除附件
      case 'caseHistory':     return json_({ ok: true, data: getHistory_(body) });      // 取案件處理進度歷程
      default:                return json_({ ok: false, error: '未知 action：' + body.action });
    }
  } catch (err) {
    return json_({ ok: false, error: String((err && err.message) || err) });
  }
}

// ===== LINE webhook：擷取群組/使用者 ID（把 /exec 設為 LINE Webhook URL 後會打到這裡）=====
// 「自動回貼 groupId」預設關閉，避免群組被洗版；只有 Script Property CAPTURE_REPLY='on' 時才會回貼
// （要換新群組時，先在編輯器執行 captureReplyOn() 抓完 ID，再執行 captureReplyOff() 關掉）
function handleWebhook_(events) {
  const p = props_();
  const token = lineCfg_().token;
  const replyOn = p.getProperty('CAPTURE_REPLY') === 'on';
  let captured = [];
  try { captured = JSON.parse(p.getProperty('CAPTURED_IDS') || '[]'); } catch (e) { captured = []; }
  (events || []).forEach(ev => {
    const src = ev.source || {};
    const id = src.groupId || src.roomId || src.userId || '';
    if (!id) return;
    const kind = src.groupId ? 'group' : (src.roomId ? 'room' : 'user');
    captured.unshift({ kind: kind, id: id, event: ev.type || '', at: new Date().toISOString() });
    if (replyOn && token && ev.replyToken) {
      const label = kind === 'group' ? '群組 groupId' : (kind === 'room' ? '多人聊天 roomId' : '個人 userId');
      const text = '✅ 本' + (kind === 'group' ? '群組' : (kind === 'room' ? '聊天室' : '對話')) +
        '的推播目標 ID（' + label + '）：\n' + id +
        '\n\n請把這串貼到系統「LINE 通知設定 → 推播目標 ID」並按「儲存設定」。';
      try {
        UrlFetchApp.fetch('https://api.line.me/v2/bot/message/reply', {
          method: 'post', contentType: 'application/json',
          headers: { Authorization: 'Bearer ' + token },
          payload: JSON.stringify({ replyToken: ev.replyToken, messages: [{ type: 'text', text: text }] }),
          muteHttpExceptions: true
        });
      } catch (e) { /* 回覆失敗不影響擷取 */ }
    }
  });
  p.setProperty('CAPTURED_IDS', JSON.stringify(captured.slice(0, 20)));
}
function getCapturedIds_() {
  try { return JSON.parse(props_().getProperty('CAPTURED_IDS') || '[]'); } catch (e) { return []; }
}
// 在編輯器執行：開啟「自動回貼 groupId」（換新群組要抓 ID 時用）
function captureReplyOn()  { props_().setProperty('CAPTURE_REPLY', 'on');  Logger.log('已開啟自動回貼 groupId'); }
// 在編輯器執行：關閉「自動回貼 groupId」（抓完 ID 後關掉，避免群組被洗版）
function captureReplyOff() { props_().deleteProperty('CAPTURE_REPLY');     Logger.log('已關閉自動回貼 groupId'); }

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

// ===== 資料表 =====
function getSheet_() {
  const ss = getSpreadsheet_();
  let sh = ss.getSheetByName(CONFIG.SHEET_NAME);
  if (!sh) sh = ss.insertSheet(CONFIG.SHEET_NAME);
  if (sh.getLastRow() === 0) sh.appendRow(HEADERS);
  return sh;
}

function rowToObj_(row) {
  const o = {};
  HEADERS.forEach((h, i) => { o[h] = row[i] !== undefined ? row[i] : ''; });
  try { o.items = o.items ? JSON.parse(o.items) : []; } catch (e) { o.items = []; }
  try { o.origItems = o.origItems ? JSON.parse(o.origItems) : []; } catch (e) { o.origItems = []; }
  try { o.pos = o.pos ? JSON.parse(o.pos) : {}; } catch (e) { o.pos = {}; }
  o.status = Math.min(Number(o.status || 0), 2);  // 舊的印刷中/已出貨/已完成(2/3/4) 一律歸為已印刷(2)
  o.amount = Number(o.amount || 0);
  // 試算表會把日期字串自動轉成 Date，讀回時正規化，避免顯示成 ISO 時間字串
  if (o.applyDate instanceof Date) o.applyDate = Utilities.formatDate(o.applyDate, 'Asia/Taipei', 'yyyy-MM-dd');
  if (o.createdAt instanceof Date) o.createdAt = o.createdAt.toISOString();
  return o;
}

function listCases_() {
  const sh = getSheet_();
  const values = sh.getDataRange().getValues();
  if (values.length <= 1) return [];
  return values.slice(1)
    .map(rowToObj_)
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)); // 新到舊
}

function pad3_(n) { return String(n).padStart(3, '0'); }

function genCaseNo_(sh, store, date) {
  const base = String(date).replace(/-/g, '');
  const rows = sh.getDataRange().getValues().slice(1);
  const storeCol = HEADERS.indexOf('store'), dateCol = HEADERS.indexOf('applyDate');
  // 試算表可能把日期存成 Date 物件，正規化後再比對，否則序號永遠是 001（同店同日案號重複）
  const norm = v => (v instanceof Date) ? Utilities.formatDate(v, 'Asia/Taipei', 'yyyyMMdd') : String(v).replace(/-/g, '').slice(0, 8);
  let seq = 0;
  rows.forEach(r => { if (r[storeCol] === store && norm(r[dateCol]) === base) seq++; });
  return 'PR' + store + base + pad3_(seq + 1);
}

// ===== 建立案件 =====
function createCase_(body) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000); // 序列化，避免跨門市同時送出時案號重複
  try {
    const sh = getSheet_();
    const c = body.case || {};
    // 防重複送出：同一次送出（cid 相同）只建立一筆；重送時直接回傳已建立的那筆
    const cid = String(body.cid || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 60);
    const cache = CacheService.getScriptCache();
    if (cid) {
      const dupNo = cache.get('dup_' + cid);
      if (dupNo) { const hit = listCases_().filter(x => x.caseNo === dupNo)[0]; if (hit) { hit.duplicate = true; return hit; } }
    }
    const items = Array.isArray(c.items) ? c.items : [];
    // 防呆：拒絕已隱藏（未開放申請）的品項，避免門市送出未開放品項
    const hiddenSet = {};
    listCatalog_().forEach(o => { if (o.hidden) hiddenSet[o.name] = true; });
    const blocked = items.filter(it => hiddenSet[it.item]).map(it => it.item);
    if (blocked.length) throw new Error('含未開放申請的品項：' + blocked.join('、'));
    const amount = items.reduce((a, it) => a + Number(it.unitPrice || 0), 0);
    const caseNo = genCaseNo_(sh, c.store, c.applyDate);
    // 抽出附件：品項圖檔（可多張）存 Drive，並把 base64 從主 cell 移除（只留張數標記），避免儲存格爆量
    items.forEach((it, i) => {
      const imgs = Array.isArray(it && it.images) ? it.images : (it && it.image ? [it.image] : []);
      let n = 0;
      imgs.forEach(img => { if (img && /^data:/.test(String(img))) { saveAttachment_(caseNo, 'item', i, img); n++; } });
      it.hasImage = n > 0;
      it.imageCount = n;
      it.images = [];
      it.image = '';
    });
    // 電子簽名（每案一張）
    if (c.signature && /^data:/.test(String(c.signature))) saveAttachment_(caseNo, 'sign', 0, c.signature);
    // 匯款明細（每案一張）
    if (c.remit && /^data:/.test(String(c.remit))) saveAttachment_(caseNo, 'remit', 0, c.remit);
    const obj = {
      caseNo: caseNo, applyDate: c.applyDate || '', dept: c.dept || '', region: c.region || '',
      store: c.store || '', supervisor: c.supervisor || supOf_(c.store) || '',
      phone: c.phone || infoOf_('STORE_PHONE', c.store) || '',
      items: JSON.stringify(items), pos: JSON.stringify(c.pos || {}),
      amount: amount, status: 0, quote: '', actual: '', adminNote: '',
      createdAt: new Date().toISOString(),
      origItems: JSON.stringify(items)   // 原始送單快照（與 items 起始相同，日後永不改動）
    };
    sh.appendRow(HEADERS.map(h => (obj[h] !== undefined ? obj[h] : '')));
    const saved = rowToObj_(HEADERS.map(h => obj[h]));
    if (cid) { try { cache.put('dup_' + cid, caseNo, 21600); } catch (e) {} }
    try { appendHistory_(caseNo, 0); } catch (e) { /* 歷程記錄失敗不影響建立 */ }
    // 通知：受理信給門市＋LINE 卡片給群組；任何失敗都不影響建立，結果回傳給前端顯示
    let mail; try { mail = sendStoreMail_(saved, null); } catch (e) { mail = { emailed: false, reason: String(e && e.message || e) }; }
    mail.line = linePush_('🆕 新文宣申請', saved, null, mail);
    saved.mail = mail;
    return saved;
  } finally {
    lock.releaseLock();
  }
}

// ===== 更新處理進度 =====
function updateCase_(body) {
  const sh = getSheet_();
  const values = sh.getDataRange().getValues();
  const col = HEADERS.indexOf('caseNo');
  const statusCol = HEADERS.indexOf('status');
  for (let i = 1; i < values.length; i++) {
    if (values[i][col] === body.caseNo) {
      const row = i + 1;
      const oldStatus = Number(values[i][statusCol] || 0);   // 先記下舊狀態，判斷是否「轉入」設計中
      const newStatus = Number(body.status || 0);
      sh.getRange(row, statusCol + 1).setValue(newStatus);
      sh.getRange(row, HEADERS.indexOf('quote') + 1).setValue(body.quote || '');
      sh.getRange(row, HEADERS.indexOf('actual') + 1).setValue(body.actual || '');
      sh.getRange(row, HEADERS.indexOf('adminNote') + 1).setValue(body.adminNote || '');
      if (body.pos !== undefined) {
        sh.getRange(row, HEADERS.indexOf('pos') + 1)
          .setValue(typeof body.pos === 'string' ? body.pos : JSON.stringify(body.pos || {}));
      }
      // 管理端可修改申請內容（items）；一併重算預估金額。origItems 永不改動（供對照）
      if (body.items !== undefined) {
        const its = Array.isArray(body.items) ? body.items : [];
        its.forEach(it => { if (it) { it.image = ''; it.images = []; } });   // 不把 base64 塞回主表
        const oldItems = String(values[i][HEADERS.indexOf('items')] || '');
        const newItems = JSON.stringify(its);
        sh.getRange(row, HEADERS.indexOf('items') + 1).setValue(newItems);
        sh.getRange(row, HEADERS.indexOf('amount') + 1).setValue(its.reduce((a, it) => a + Number(it.unitPrice || 0), 0));
        if (oldItems !== newItems) { try { appendHistoryNote_(body.caseNo, '✏️ 申請內容經管理端修改'); } catch (e) {} }
      }
      const updated = rowToObj_(sh.getRange(row, 1, 1, HEADERS.length).getValues()[0]);
      // 狀態有變更才記一筆進度歷程
      if (newStatus !== oldStatus) {
        try { appendHistory_(updated.caseNo, newStatus); } catch (e) { /* 歷程記錄失敗不影響更新 */ }
      }
      // 只在「轉入」設計中（舊≠設計中、新=設計中）時自動派信給設計／相關部門；寄信失敗不影響更新
      if (newStatus === DESIGN_STATUS && oldStatus !== DESIGN_STATUS) {
        try { sendDesignEmail_(updated); } catch (e) { /* 寄信失敗不影響更新 */ }
      }
      // 只在「轉入」已印刷（舊≠已印刷、新=已印刷）時自動發 LINE 通知申請群組；推播失敗不影響更新
      if (newStatus === PRINTED_STATUS && oldStatus !== PRINTED_STATUS) {
        try { sendPrintedEmail_(updated); } catch (e) { /* 寄信失敗不影響更新 */ }
      }
      // 狀態有變更：寄信通知門市＋LINE 卡片（取代原本只有「已印刷」才推的純文字）
      if (newStatus !== oldStatus) {
        let mail; try { mail = sendStoreMail_(updated, oldStatus); } catch (e) { mail = { emailed: false, reason: String(e && e.message || e) }; }
        const chg = [['處理進度', (STATUS_LABELS[oldStatus] || '') + ' → ' + (STATUS_LABELS[newStatus] || '')]];
        if (updated.quote) chg.push(['設計部報價', String(updated.quote)]);
        mail.line = linePush_(LINE_HEAD_[newStatus] || '🔔 進度更新', updated, chg, mail);
        updated.mail = mail;
      }
      return updated;
    }
  }
  throw new Error('找不到案件：' + body.caseNo);
}

// ===== LINE 設定（存在 Script Properties，全門市共用）=====
function lineCfg_() {
  const p = props_();
  return {
    token:    p.getProperty('LINE_TOKEN')    || CONFIG.LINE_TOKEN,
    to:       p.getProperty('LINE_TO')       || CONFIG.LINE_TO,
    template: p.getProperty('LINE_TEMPLATE') || CONFIG.LINE_TEMPLATE,
    link:     p.getProperty('LINE_LINK')     || CONFIG.LINE_LINK
  };
}
// 回傳目前 LINE 設定（不含 token，供前端表單載入現值，避免瀏覽器快取覆蓋）
function getLine_() {
  const c = lineCfg_();
  return { to: c.to || '', link: c.link || '', template: c.template || '' };
}
function saveLine_(body) {
  const p = props_();
  const line = body.line || {};
  if (line.token    !== undefined) p.setProperty('LINE_TOKEN',    String(line.token || '').trim());
  if (line.to       !== undefined) p.setProperty('LINE_TO',       String(line.to    || '').trim());
  if (line.template !== undefined) p.setProperty('LINE_TEMPLATE', String(line.template || ''));
  if (line.link     !== undefined) p.setProperty('LINE_LINK',     String(line.link || '').trim());
  return { saved: true };
}

// ===== Email 通知設定（狀態轉「設計中」時自動寄信給相關部門；存 Script Properties，全門市共用）=====
function defaultEmailCfg_() {
  return {
    enabled: false,
    to: '',                                                    // 收件信箱，多個用逗號／分號分隔
    subject: '【文宣申請】{caseNo} {store} 已進入設計中',
    template:
      '文宣申請案件已進入「設計中」，請設計／相關部門接手：\n\n' +
      '案號：{caseNo}\n' +
      '門市：{store}（{region}）\n' +
      '申請日期：{applyDate}\n' +
      '聯絡電話：{phone}\n' +
      '申請品項：\n{items}\n' +
      '預估金額：{amount}\n' +
      '設計部報價：{quote}\n' +
      '處理備註：{adminNote}\n' +
      '連結：{link}'
  };
}
// 「已印刷」通知督導的信件預設內容
function defaultPrintedEmailCfg_() {
  return {
    subject: '【文宣印刷完成】{caseNo} {store}',
    template:
      '{supervisor} 督導您好，以下門市的文宣申請已完成印刷：\n\n' +
      '案號：{caseNo}\n' +
      '門市：{store}（{region}）\n' +
      '申請日期：{applyDate}\n' +
      '申請品項：\n{items}\n' +
      '設計部報價：{quote}\n' +
      '狀態：已印刷 ✅\n' +
      '連結：{link}'
  };
}
function getEmailCfg_() {
  const p = props_(), d = defaultEmailCfg_(), pd = defaultPrintedEmailCfg_();
  return {
    enabled:  p.getProperty('EMAIL_ENABLED') === 'true',
    to:       p.getProperty('EMAIL_TO')       || d.to,
    subject:  p.getProperty('EMAIL_SUBJECT')  || d.subject,
    template: p.getProperty('EMAIL_TEMPLATE') || d.template,
    // 轉「設計中」時是否一併通知該門市督導（預設開）
    supEnabled:     p.getProperty('EMAIL_SUP_ENABLED') !== 'false',
    // 轉「已印刷」時寄信通知該門市督導（預設開）
    printedEnabled: p.getProperty('EMAIL_PRINTED_ENABLED') !== 'false',
    // 「已印刷」信是否也副知相關部門收件信箱（預設關）
    printedToDept:  p.getProperty('EMAIL_PRINTED_TO_DEPT') === 'true',
    printedSubject:  p.getProperty('EMAIL_PRINTED_SUBJECT')  || pd.subject,
    printedTemplate: p.getProperty('EMAIL_PRINTED_TEMPLATE') || pd.template,
    supEmails:   supEmailMap_(),        // {督導:信箱}
    supervisors: supervisorList_()      // 目前門市對照裡的所有督導
  };
}
function saveEmail_(body) {
  const p = props_(), e = body.email || {};
  if (e.enabled  !== undefined) p.setProperty('EMAIL_ENABLED',  e.enabled ? 'true' : 'false');
  if (e.to       !== undefined) p.setProperty('EMAIL_TO',       String(e.to || '').trim());
  if (e.subject  !== undefined) p.setProperty('EMAIL_SUBJECT',  String(e.subject || ''));
  if (e.template !== undefined) p.setProperty('EMAIL_TEMPLATE', String(e.template || ''));
  if (e.supEnabled     !== undefined) p.setProperty('EMAIL_SUP_ENABLED',     e.supEnabled ? 'true' : 'false');
  if (e.printedEnabled !== undefined) p.setProperty('EMAIL_PRINTED_ENABLED', e.printedEnabled ? 'true' : 'false');
  if (e.printedToDept  !== undefined) p.setProperty('EMAIL_PRINTED_TO_DEPT', e.printedToDept ? 'true' : 'false');
  if (e.printedSubject  !== undefined) p.setProperty('EMAIL_PRINTED_SUBJECT',  String(e.printedSubject || ''));
  if (e.printedTemplate !== undefined) p.setProperty('EMAIL_PRINTED_TEMPLATE', String(e.printedTemplate || ''));
  if (e.supEmails && typeof e.supEmails === 'object') saveSupEmails_(e.supEmails);
  return { saved: true };
}
// 收件字串正規化：逗號／分號／空白皆可分隔，輸出 MailApp 接受的逗號清單
function normEmailTo_(raw) {
  const seen = {};
  return String(raw || '').split(/[,;\s]+/).map(s => s.trim()).filter(s => {
    if (!s || seen[s.toLowerCase()]) return false;
    seen[s.toLowerCase()] = true;
    return true;
  }).join(',');
}
// 用案件資料套入主旨／內容範本（與 LINE 共用代入欄位，另含 {quote}{actual}{adminNote}{status}）
function buildEmailText_(obj, tpl) {
  const link = lineCfg_().link || CONFIG.LINE_LINK;
  const map = {
    '{caseNo}': obj.caseNo || '', '{store}': obj.store || '', '{region}': obj.region || '',
    '{applyDate}': obj.applyDate || '', '{dept}': obj.dept || '',
    '{supervisor}': obj.supervisor || supOf_(obj.store) || '',
    '{phone}': obj.phone || '', '{items}': itemsSummary_(obj.items),
    '{amount}': '$' + Number(obj.amount || 0).toLocaleString('en-US'),
    '{quote}': obj.quote || '—', '{actual}': obj.actual || '—', '{adminNote}': obj.adminNote || '—',
    '{status}': STATUS_LABELS[obj.status] || '', '{link}': link || ''
  };
  let s = String(tpl);
  Object.keys(map).forEach(k => { s = s.split(k).join(map[k]); });
  return s;
}
// 狀態轉入「設計中」時呼叫：寄信給相關部門，並（預設）一併通知該門市督導
function sendDesignEmail_(obj) {
  const cfg = getEmailCfg_();
  if (!cfg.enabled) return { sent: false, reason: 'disabled' };
  const supTo = cfg.supEnabled ? supEmailFor_(obj.store) : '';
  const to = normEmailTo_([cfg.to, supTo].join(','));
  if (!to) return { sent: false, reason: 'no-recipient' };
  MailApp.sendEmail({
    to: to,
    subject: buildEmailText_(obj, cfg.subject || defaultEmailCfg_().subject),
    body: buildEmailText_(obj, cfg.template || defaultEmailCfg_().template)
  });
  return { sent: true, to: to };
}
// 狀態轉入「已印刷」時呼叫：寄信通知該門市督導（可選擇是否副知相關部門）
function sendPrintedEmail_(obj) {
  const cfg = getEmailCfg_();
  if (!cfg.printedEnabled) return { sent: false, reason: 'disabled' };
  const pd = defaultPrintedEmailCfg_();
  const to = normEmailTo_([supEmailFor_(obj.store), (cfg.printedToDept ? cfg.to : '')].join(','));
  if (!to) return { sent: false, reason: 'no-recipient' };   // 該門市督導未設信箱＝不寄
  MailApp.sendEmail({
    to: to,
    subject: buildEmailText_(obj, cfg.printedSubject || pd.subject),
    body: buildEmailText_(obj, cfg.printedTemplate || pd.template)
  });
  return { sent: true, to: to };
}
// 管理端「發送測試信」：寄到目前設定（或前端帶入）的收件信箱
function emailTest_(body) {
  const cfg = (body && body.email) || getEmailCfg_();
  // body.to（選填）＝直接指定收件信箱，用於「督導 Email」逐列測試
  const to = normEmailTo_((body && body.to) || cfg.to);
  if (!to) return { ok: false, detail: '尚未填寫收件信箱' };
  const who = (body && body.who) ? String(body.who) : '';
  MailApp.sendEmail({
    to: to,
    subject: '【測試】文宣申請 Email 通知' + (who ? '（' + who + '）' : ''),
    body: '收到這封代表 Email 通知串接成功 ✅\n' +
      (who ? '（' + who + ' 督導負責的門市，案件轉「設計中」／「已印刷」時就會寄到此信箱）\n'
           : '（之後門市案件被改為「設計中」時，就會自動寄到此信箱）\n') +
      '時間：' + Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy/MM/dd HH:mm')
  });
  return { ok: true, to: to };
}
// 一次性：在編輯器上方選此函式按「執行」，同意 Gmail 寄信＋對外連線（LINE）權限（新增 MailApp 後第一次必做），並寄一封驗證信給自己
function authorizeEmail() {
  const me = Session.getEffectiveUser().getEmail();
  // 同時觸發 UrlFetchApp（LINE 推播）權限，確保同意畫面一次把「連線到外部服務」+「傳送電子郵件」兩個權限都要齊
  try { UrlFetchApp.fetch('https://api.line.me/', { muteHttpExceptions: true }); } catch (e) { /* 只為觸發授權，結果不重要 */ }
  MailApp.sendEmail(me, '文宣申請系統｜權限已開通', '收到這封代表 Gmail 寄信＋對外連線（LINE）權限都已授權成功，自動派信與 LINE 推播即可運作。');
  Logger.log('已授權並寄出測試信至：' + me);
}

// 一次性診斷：在編輯器執行此函式（不包 try/catch），強制跳出「連線到外部服務」授權並當場打 LINE。
// 執行紀錄會印出 HTTP 狀態：200=LINE 推播成功；401/400=權限已下但 token 或內容有誤；若直接報「沒有權限」=external_request 沒授權成功。
function forceAuthLine() {
  const token = lineCfg_().token;
  if (!token) { Logger.log('⚠ 尚未在前端「通知設定」儲存 LINE token'); return '缺少 token'; }
  const res = UrlFetchApp.fetch('https://api.line.me/v2/bot/message/broadcast', {
    method: 'post', contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + token },
    payload: JSON.stringify({ messages: [{ type: 'text', text: '【編輯器測試】LINE 對外連線權限已開通 ✅' }] }),
    muteHttpExceptions: true
  });
  Logger.log('HTTP ' + res.getResponseCode() + ' : ' + res.getContentText());
  return 'HTTP ' + res.getResponseCode();
}

// 一次性：在編輯器執行此函式，同意「查看與管理 Google Drive」權限（附件改存 Drive 後第一次必做），
// 並建立附件資料夾。執行後印出資料夾網址代表成功。
function authorizeDrive() {
  const folder = getAttachFolder_();               // 首次會建立附件資料夾，並觸發 Drive 授權
  Logger.log('✅ Drive 已授權。附件資料夾：' + folder.getUrl());
  return folder.getUrl();
}

// 申請品項摘要：每項一行「品名 ×數量」
function itemsSummary_(items) {
  return (items || []).map(it => '・' + (it.item || '') + ' ×' + (it.qty || '')).join('\n');
}
function buildLineMsg_(obj, line) {
  const tpl  = (line && line.template) || CONFIG.LINE_TEMPLATE;
  const link = (line && line.link)     || CONFIG.LINE_LINK;
  const map = {
    '{caseNo}':     obj.caseNo     || '', '{store}':  obj.store  || '', '{region}': obj.region || '',
    '{applyDate}':  obj.applyDate  || '', '{dept}':   obj.dept   || '', '{supervisor}': obj.supervisor || '',
    '{phone}':      obj.phone      || '', '{items}':  itemsSummary_(obj.items),
    '{amount}':     '$' + Number(obj.amount || 0).toLocaleString('en-US'), '{link}': link || ''
  };
  let s = String(tpl);
  Object.keys(map).forEach(k => { s = s.split(k).join(map[k]); });
  return s;
}

// 有填目標 ID => push 給指定對象；沒填 ID => 改用 broadcast 廣播。
function pushLine_(obj, line) {
  return pushLineRaw_(buildLineMsg_(obj, line), line);
}
// 直接推播一段文字（申請通知、已印刷通知共用同一套目標/廣播邏輯）
function pushLineRaw_(text, line) {
  const token = (line && line.token) || CONFIG.LINE_TOKEN;
  const toRaw = (line && line.to)    || CONFIG.LINE_TO;
  if (!token) return { targets: 0, results: [] };
  const messages = [{ type: 'text', text: text }];
  const targets = String(toRaw || '').split(',').map(s => s.trim()).filter(Boolean);
  if (!targets.length) {
    const res = UrlFetchApp.fetch('https://api.line.me/v2/bot/message/broadcast', {
      method: 'post', contentType: 'application/json',
      headers: { Authorization: 'Bearer ' + token },
      payload: JSON.stringify({ messages: messages }), muteHttpExceptions: true
    });
    return { targets: 0, broadcast: true, results: [{ code: res.getResponseCode(), detail: res.getContentText() }] };
  }
  const results = targets.map(id => {
    const res = UrlFetchApp.fetch('https://api.line.me/v2/bot/message/push', {
      method: 'post', contentType: 'application/json',
      headers: { Authorization: 'Bearer ' + token },
      payload: JSON.stringify({ to: id, messages: messages }), muteHttpExceptions: true
    });
    return { to: id, code: res.getResponseCode(), detail: res.getContentText() };
  });
  return { targets: targets.length, results: results };
}

// 測試訊息：用「廣播」發送，不需任何目標 ID（會送給所有加過此官方帳號好友的人）
// 測試推播：走與實際通知完全相同的路徑（lineCfg_ 的 token＋目標）。
// 有設推播目標→push 進該群組；沒設才會退回廣播。避免「測試成功但群組收不到」的誤判。
function pushGroupTest_(body) {
  const cfg = lineCfg_();
  const line = {
    token: (body && body.line && body.line.token) || cfg.token,
    to:    (body && body.line && body.line.to !== undefined) ? body.line.to : cfg.to
  };
  if (!line.token) return { code: 0, detail: '缺少 LINE Channel access token' };
  const msg = '【測試訊息】門市文宣申請系統\n收到這則代表 LINE 通知已串接成功 ✅\n（與門市送單、轉已印刷的通知走同一條路徑）\n時間：' +
    Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy/MM/dd HH:mm');
  const r = pushLineRaw_(msg, line);
  const first = (r.results && r.results[0]) || {};
  return { code: first.code || 0, to: first.to || '(broadcast)', broadcast: !!r.broadcast, detail: String(first.detail || '').slice(0, 200) };
}
function pushTest_(body) {
  const token = (body.line && body.line.token) || lineCfg_().token;
  if (!token) return { code: 0, detail: '缺少 LINE Channel access token' };
  const msg = '【測試訊息】門市文宣申請系統\n收到這則代表 LINE 串接成功 ✅\n時間：' +
    Utilities.formatDate(new Date(), 'Asia/Taipei', 'yyyy/MM/dd HH:mm');
  const res = UrlFetchApp.fetch('https://api.line.me/v2/bot/message/broadcast', {
    method: 'post', contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + token },
    payload: JSON.stringify({ messages: [{ type: 'text', text: msg }] }), muteHttpExceptions: true
  });
  return { code: res.getResponseCode(), detail: res.getContentText() };
}

// ===== 刪除案件（管理）=====
function deleteAttachmentsForCase_(caseNo) {
  const sh = getAttachSheet_();
  const v = sh.getDataRange().getValues();
  for (let i = v.length - 1; i >= 1; i--) {           // 由下往上刪，避免列號位移
    if (String(v[i][0]) === String(caseNo)) {
      const ref = String(v[i][3] || '');
      if (ref && !/^data:/.test(ref)) { try { DriveApp.getFileById(ref).setTrashed(true); } catch (e) {} }  // 連 Drive 檔一起丟垃圾桶
      sh.deleteRow(i + 1);
    }
  }
}
function deleteHistoryForCase_(caseNo) {
  const sh = getHistorySheet_();
  const v = sh.getDataRange().getValues();
  for (let i = v.length - 1; i >= 1; i--) {           // 由下往上刪，避免列號位移
    if (String(v[i][0]) === String(caseNo)) sh.deleteRow(i + 1);
  }
}
function deleteCase_(body) {
  deleteAttachmentsForCase_(body.caseNo);             // 連同附件（圖檔/簽名）一起刪除
  deleteHistoryForCase_(body.caseNo);                 // 連同進度歷程一起刪除
  const sh = getSheet_();
  const values = sh.getDataRange().getValues();
  const col = HEADERS.indexOf('caseNo');
  for (let i = 1; i < values.length; i++) {
    if (values[i][col] === body.caseNo) {
      sh.deleteRow(i + 1);
      return { deleted: true, caseNo: body.caseNo };
    }
  }
  throw new Error('找不到案件：' + body.caseNo);
}

// ═══════════════ 門市通知（與物料異常／修繕同一套做法）═══════════════
// Email：送出寄受理信、狀態變更寄通知，收件人＝門店資料表的「門市Email」
// LINE ：新申請與每次狀態變更推 Flex 卡片（被拒收自動改純文字），按鈕直接打開該案件；@ 該門市督導
const SITE = {
  STORE_URL: 'https://johney8590-svg.github.io/promo-apply-web/index.html',   // 門市頁（Script Property: SITE_URL 可覆寫）
  ADMIN_URL: 'https://johney8590-svg.github.io/promo-apply-web/admin.html'    // 管理頁（Script Property: ADMIN_URL 可覆寫）
};
const LINE_HEAD_ = ['🕒 待處理', '🎨 設計中', '✅ 已印刷'];
function siteUrl_()  { return props_().getProperty('SITE_URL')  || SITE.STORE_URL; }
function adminUrl_() { return props_().getProperty('ADMIN_URL') || SITE.ADMIN_URL; }
// 門市端「我的案件」深連結（門市頁，不含管理入口）
function mineLink_(c) { return siteUrl_() + '?tab=mine&store=' + encodeURIComponent(c.store || '') + '&no=' + encodeURIComponent(c.caseNo || ''); }
// 管理端深連結：點了直接打開該案件
function caseLink_(c) { return adminUrl_() + '?case=' + encodeURIComponent(c.caseNo || ''); }
function money_(n) { return '$' + Number(n || 0).toLocaleString('en-US'); }
function itemsLine_(items) { return (items || []).map(it => (it.item || '') + ' ×' + (it.qty || '-')).join('、') || '-'; }

// 寄給門市：oldStatus＝null 代表剛送出的新案（受理信）
function sendStoreMail_(c, oldStatus) {
  const to = storeEmail_(c.store);
  if (!to) return { emailed: false, reason: '門店資料表找不到「' + c.store + '」的門市Email' };
  const isNew = oldStatus == null;
  const cur = STATUS_LABELS[c.status] || '', from = isNew ? '' : (STATUS_LABELS[oldStatus] || '');
  const lead = isNew ? '已收到貴門市的文宣申請，總部將儘速處理：' : '貴門市的文宣申請，處理進度已更新為「' + cur + '」：';
  const subject = '【文宣申請｜' + (isNew ? '已受理' : cur) + '】' + c.store + '（' + c.caseNo + '）';
  const chg = isNew ? [] : [['處理進度', from + ' → ' + cur]];
  const rows = [['案號', c.caseNo], ['門市', c.store], ['申請日期', c.applyDate || '-'], ['申請品項', itemsLine_(c.items)],
                ['預估金額', money_(c.amount)], ['處理進度', isNew ? cur : from + ' → ' + cur]];
  if (c.quote) rows.push(['設計部報價', String(c.quote)]);
  const link = mineLink_(c);
  let h = '<div style="font-family:sans-serif;font-size:14px;line-height:1.7;color:#2c2c2c">';
  h += '<p>' + esc_(c.store) + ' 夥伴您好：</p><p>' + esc_(lead) + '</p>' + updBoxHtml_(chg) + '<table style="border-collapse:collapse">';
  rows.forEach(r => {
    const on = !isNew && r[0] === '處理進度';
    h += '<tr' + (on ? ' style="background:#FFF4CC"' : '') + '><td style="padding:2px 12px 2px ' + (on ? '6px' : '0') + ';color:#6b6b6b;white-space:nowrap;vertical-align:top">' + esc_(r[0]) + '</td><td style="padding:2px ' + (on ? '6px' : '0') + ' 2px 0' + (on ? ';font-weight:700' : '') + '">' + esc_(r[1]) + '</td></tr>';
  });
  h += '</table><p style="margin-top:18px"><a href="' + link + '" style="display:inline-block;background:#2D5016;color:#fff;padding:11px 22px;border-radius:8px;text-decoration:none;font-weight:700">查看申請進度（我的案件）</a></p>';
  h += '<p style="font-size:12px;color:#888">按鈕無法點擊時，請複製此網址到瀏覽器開啟：<br>' + esc_(link) + '</p>';
  h += '<p style="color:#999;font-size:12px;margin-top:16px">（本信由 UG 門市文宣申請系統自動發送，請勿直接回覆）</p></div>';
  const text = c.store + ' 夥伴您好：\n\n' + lead + '\n\n' + updBoxText_(chg) + rows.map(r => r[0] + '：' + r[1]).join('\n') + '\n\n查看申請進度（我的案件）：' + link;
  try { MailApp.sendEmail({ to: to, subject: subject, body: text, htmlBody: h }); return { emailed: true, to: to }; }
  catch (e) { return { emailed: false, reason: String(e && e.message || e) }; }
}
// LINE 卡片：head＝標題列；chg＝本次異動 [[欄位,內容]]；回傳 { ok, reason }，任何錯誤都不影響案件儲存
function linePush_(head, c, chg, mail) {
  try {
    const sup = c.supervisor || supOf_(c.store) || '';
    const cut = (x, n) => { x = String(x == null ? '' : x); return x.length > n ? x.slice(0, n) + '…' : x; };
    const mailLine = !mail ? '' : (mail.emailed ? '✉️ 已 Email 通知門市' : '⚠️ 門市通知信未寄出：' + cut(mail.reason || '原因不明', 80));
    const L = [head + '｜' + c.store, '案號 ' + c.caseNo, '━━━━━━━━━━'];
    (chg || []).forEach(r => L.push('▶ ' + r[0] + '：' + cut(r[1], 400)));
    L.push('申請品項：' + cut(itemsLine_(c.items), 300));
    L.push('預估金額：' + money_(c.amount) + '｜督導：' + (sup || '-'));
    if (mailLine) L.push(mailLine);
    L.push('查看案件：' + caseLink_(c));
    const info = [['案號', c.caseNo], ['申請日期', c.applyDate || '-'], ['預估金額', money_(c.amount)]];
    if (c.quote) info.push(['設計部報價', String(c.quote)]);
    if (c.phone) info.push(['門市電話', String(c.phone)]);
    info.push(['督導', sup || '-']);
    const flex = flexCard_({ head: head, title: c.store + '｜文宣申請', sub: '督導：' + (sup || '-'),
      changes: (chg && chg.length) ? chg : [['申請品項', cut(itemsLine_(c.items), 300)]], chgTitle: (chg && chg.length) ? '' : '申請內容',
      info: (chg && chg.length) ? [['申請品項', cut(itemsLine_(c.items), 200)]].concat(info) : info,
      note: mail ? { ok: !!mail.emailed, text: mailLine } : null, link: caseLink_(c), linkLabel: '查看案件' });
    return pushText_(L.join('\n'), flex, [sup]);
  } catch (e) { return { ok: false, reason: String(e && e.message || e) }; }
}
// 門市端「我的案件」：只回該門市的案件，且只給門市可看的欄位（不含電話、內部備註、POS 設定、簽名／匯款明細／圖檔）
function listMine_(body) {
  const store = String(body.store || '').trim();
  if (!store) return [];
  const key = normStore_(store);
  return listCases_().filter(c => c.store === store || normStore_(c.store) === key).slice(0, 300).map(c => ({
    caseNo: c.caseNo, applyDate: c.applyDate, region: c.region, store: c.store, supervisor: c.supervisor,
    items: (c.items || []).map(it => { const o = Object.assign({}, it); o.images = []; o.image = ''; return o; }),
    amount: c.amount, status: c.status, quote: c.quote, actual: c.actual, createdAt: c.createdAt, pos: {}, adminNote: '', phone: ''
  }));
}
// 門市送出後連線中斷時，用同一個 cid 查這筆是否其實已建立（避免重按造成兩筆）
function submitStatus_(body) {
  const cid = String(body.cid || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 60);
  if (!cid) return { found: false };
  const no = CacheService.getScriptCache().get('dup_' + cid);
  if (!no) return { found: false };
  const hit = listCases_().filter(c => c.caseNo === no)[0];
  return hit ? { found: true, case: hit } : { found: false };
}
// 在編輯器手動執行：確認本系統用的是哪一個 LINE 官方帳號（只記錄名稱與 ID，不顯示金鑰）
function lineBotInfo() {
  const line = lineCfg_();
  if (!line.token) { Logger.log('尚未設定 LINE Token'); return; }
  const res = UrlFetchApp.fetch('https://api.line.me/v2/bot/info', { headers: { Authorization: 'Bearer ' + line.token }, muteHttpExceptions: true });
  let j = {}; try { j = JSON.parse(res.getContentText()); } catch (e) {}
  Logger.log('LINE 官方帳號：' + (j.displayName || '?') + '｜' + (j.basicId || '?') + '｜推播目標數：' + String(line.to || '').split(',').filter(x => x.trim()).length + '｜HTTP ' + res.getResponseCode());
}
function esc_(x) { return String(x == null ? '' : x).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
function storeEmail_(store) {
  const cache = CacheService.getScriptCache();
  let map = null;
  try { map = JSON.parse(cache.get('STORE_EMAILS') || 'null'); } catch (e) { map = null; }
  if (!map) {
    map = {};
    const values = masterSheet_().getDataRange().getValues();
    let hr = -1, cStore = -1, cMail = -1;
    for (let i = 0; i < Math.min(values.length, 12); i++) {
      const row = values[i].map(x => String(x == null ? '' : x).replace(/\s/g, ''));
      if (row.indexOf('門市') >= 0) {
        hr = i; cStore = row.indexOf('門市');
        cMail = row.indexOf('門市Email');
        if (cMail < 0) cMail = row.map(x => /mail|信箱/i.test(x)).indexOf(true);
        break;
      }
    }
    if (hr >= 0 && cMail >= 0) {
      for (let i = hr + 1; i < values.length; i++) {
        const n = normStore_(values[i][cStore]); const m = String(values[i][cMail] || '').trim();
        if (n && m.indexOf('@') > 0) map[n] = m;        // 同店兩列（直營→加盟）以後面的為準
      }
    }
    try { cache.put('STORE_EMAILS', JSON.stringify(map), 21600); } catch (e) {}
  }
  return map[normStore_(store)] || '';
}
function updBoxHtml_(chg) {
  if (!chg || !chg.length) return '';
  let h = '<div style="background:#FFF4CC;border-left:5px solid #E0A100;padding:10px 14px;margin:12px 0;border-radius:4px">';
  h += '<div style="font-weight:700;color:#8A5A00;margin-bottom:4px">★ 本次更新</div>';
  chg.forEach(r => { h += '<div style="font-size:15px"><b>' + esc_(r[0]) + '：</b><b style="color:#B21F2D">' + esc_(r[1]) + '</b></div>'; });
  return h + '</div>';
}
function updBoxText_(chg) {
  if (!chg || !chg.length) return '';
  return '★★ 本次更新 ★★\n' + chg.map(r => '▶ 【' + r[0] + '】' + r[1]).join('\n') + '\n\n';
}
function flexStr_(s, n) { s = String(s == null ? '' : s).replace(/\s+$/, ''); if (!s) s = '-'; return s.length > n ? s.slice(0, n) + '…' : s; }
function flexColor_(head) {
  head = String(head || '');
  if (head.indexOf('催辦') >= 0) return '#D84315';                                        // 補件催辦：橘紅（逾期要追）
  if (head.indexOf('補件') >= 0) return '#B26A00';                                        // 補件相關：琥珀
  if (head.indexOf('待討論') >= 0 || head.indexOf('無法') >= 0) return '#AD1457';         // 卡關需決策：桃紅
  if (head.indexOf('已結案') >= 0 || head.indexOf('已處理') >= 0 || head.indexOf('已印刷') >= 0) return '#2E7D32';       // 完成：綠（只有完成用綠）
  if (head.indexOf('更換負責單位') >= 0 || head.indexOf('處理方式變更') >= 0 || head.indexOf('設計中') >= 0) return '#6A1B9A';   // 處理方向改變：紫
  if (head.indexOf('🆕') >= 0 || head.indexOf('新修繕') >= 0) return '#1565C0';           // 新登記／新案件：藍
  return '#455A64';                                                                       // 例行狀態／進度更新：灰藍
}
function flexCard_(opt) {
  var body = [];
  if (opt.changes && opt.changes.length) {
    var box = [{ type: 'text', text: opt.chgTitle || '★ 本次更新', size: 'xs', weight: 'bold', color: '#8A5A00' }];
    opt.changes.slice(0, 8).forEach(function (r) {
      box.push({ type: 'box', layout: 'vertical', margin: 'sm', contents: [
        { type: 'text', text: flexStr_(r[0], 40), size: 'xs', color: '#8A5A00' },
        { type: 'text', text: flexStr_(r[1], 500), size: 'md', weight: 'bold', color: '#B21F2D', wrap: true }
      ] });
    });
    body.push({ type: 'box', layout: 'vertical', backgroundColor: '#FFF4CC', cornerRadius: 'md', paddingAll: 'md', contents: box });
  }
  (opt.blocks || []).forEach(function (b, i) {
    if (i || body.length) body.push({ type: 'separator', margin: 'md' });
    body.push({ type: 'box', layout: 'vertical', margin: 'md', contents: [
      { type: 'text', text: flexStr_(b.title, 80), size: 'sm', weight: 'bold', color: '#2C2C2C', wrap: true },
      { type: 'text', text: flexStr_(b.main, 200), size: 'sm', weight: 'bold', color: '#B21F2D', wrap: true },
      { type: 'text', text: flexStr_(b.sub, 200), size: 'xs', color: '#888888', wrap: true }
    ] });
  });
  if (opt.info && opt.info.length) {
    if (body.length) body.push({ type: 'separator', margin: 'md' });
    opt.info.forEach(function (r, i) {
      body.push({ type: 'box', layout: 'baseline', spacing: 'sm', margin: i ? 'sm' : 'md', contents: [
        { type: 'text', text: flexStr_(r[0], 20), size: 'sm', color: '#888888', flex: 2 },
        { type: 'text', text: flexStr_(r[1], 300), size: 'sm', color: '#2C2C2C', wrap: true, flex: 5 }
      ] });
    });
  }
  if (opt.note && opt.note.text) body.push({ type: 'text', text: flexStr_(opt.note.text, 200), size: 'sm', margin: 'md', wrap: true, weight: 'bold', color: opt.note.ok ? '#2D5016' : '#B21F2D' });
  if (!body.length) body.push({ type: 'text', text: '-', size: 'sm' });
  var bubble = { type: 'bubble',
    header: { type: 'box', layout: 'vertical', backgroundColor: flexColor_(opt.head), paddingAll: 'lg', contents: [
      { type: 'text', text: flexStr_(opt.head, 60), size: 'sm', weight: 'bold', color: '#FFFFFF', wrap: true },
      { type: 'text', text: flexStr_(opt.title, 120), size: 'lg', weight: 'bold', color: '#FFFFFF', wrap: true, margin: 'xs' }
    ] },
    body: { type: 'box', layout: 'vertical', paddingAll: 'lg', contents: body } };
  if (opt.sub) bubble.header.contents.push({ type: 'text', text: flexStr_(opt.sub, 60), size: 'xs', color: '#FFFFFF', margin: 'sm' });   // 標題列第三行：督導
  if (opt.link && /^https:\/\/\S+$/.test(String(opt.link)) && String(opt.link).length <= 1000)
    bubble.footer = { type: 'box', layout: 'vertical', contents: [
      { type: 'button', style: 'primary', height: 'sm', color: '#2D5016', action: { type: 'uri', label: flexStr_(opt.linkLabel || '查看案件', 20), uri: String(opt.link) } } ] };
  return bubble;
}
function flexMsg_(alt, bubble) { return { type: 'flex', altText: flexStr_(alt, 380), contents: bubble }; }
function pushText_(text, flex, sups) {
  let at = null; try { at = mentionMsg_(sups, text); } catch (e) { at = null; }
  const tm = { type: 'text', text: text }, variants = [];
  if (flex) { const fm = flexMsg_(text, flex); if (at) variants.push([at, fm]); variants.push([fm]); }
  if (at) variants.push([at, tm]);
  for (let i = 0; i < variants.length; i++) {
    let r; try { r = pushMsgs_(variants[i]); } catch (e) { r = { ok: false }; }
    if (r && r.ok) return r;
  }
  return pushMsgs_([tm]);
}
function repairPeer_() { return PEER_SYSTEMS.filter(p => p.name === '修繕進度系統')[0]; }
function supLineIds_() {
  const cache = CacheService.getScriptCache();
  try { const c = cache.get('SUP_LINE_IDS'); if (c) return JSON.parse(c); } catch (e) {}
  let ids = {};
  try {
    const repair = repairPeer_();
    if (repair) {
      const res = UrlFetchApp.fetch(repair.url, { method: 'post', contentType: 'application/json',
        payload: JSON.stringify(Object.assign({ action: 'supLineIds' }, repair.auth)), muteHttpExceptions: true });
      const j = JSON.parse(res.getContentText());
      if (j.ok && j.ids) ids = j.ids;
    }
  } catch (e) {}
  try { cache.put('SUP_LINE_IDS', JSON.stringify(ids), 600); } catch (e) {}
  return ids;
}
function mentionMsg_(sups, headline) {
  const ids = supLineIds_(), sub = {}, tags = [], seen = {};
  (sups || []).forEach(s => {
    const id = ids[s];
    if (!id || seen[id] || tags.length >= 10) return;
    seen[id] = 1; const k = 's' + tags.length;
    sub[k] = { type: 'mention', mentionee: { type: 'user', userId: id } };
    tags.push('{' + k + '}');
  });
  if (!tags.length) return null;
  return { type: 'textV2', text: tags.join(' ') + ' ' + String(headline || '').split('\n')[0].replace(/[{}]/g, '').slice(0, 120), substitution: sub };
}
function pushMsgs_(msgs) {
  const line = lineCfg_();
  if (!line.token) return { ok: false, reason: '未設定 LINE 通知' };
  const targets = String(line.to || '').split(',').map(x => x.trim()).filter(Boolean);
  const call = (url, payload) => UrlFetchApp.fetch(url, { method: 'post', contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + line.token }, payload: JSON.stringify(payload), muteHttpExceptions: true });
  const codes = !targets.length ? [call('https://api.line.me/v2/bot/message/broadcast', { messages: msgs }).getResponseCode()]
    : targets.map(id => call('https://api.line.me/v2/bot/message/push', { to: id, messages: msgs }).getResponseCode());
  const ok = codes.every(x => x === 200);
  return { ok: ok, reason: ok ? '' : 'LINE 回應 ' + codes.join(',') };
}
