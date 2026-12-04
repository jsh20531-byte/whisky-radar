/**
 * 위스키 실시간 레이더 v11 - 24시간 백그라운드 자동 스캐너
 * - Node.js 20+ 내장 fetch 사용 (별도 npm 패키지 설치 불필요)
 * - GitHub Actions에서 매시 정각 실행되어 루트 경로에 snapshot.json을 생성합니다.
 */
import fs from 'node:fs/promises';
import path from 'node:path';

const MCP_ENDPOINT = process.env.MCP_ENDPOINT || 'https://mcp.aka.page/mcp';
const GRID_STEP_KM = Number(process.env.GRID_STEP_KM || 3.0);
const CONCURRENCY = Math.max(1, Math.min(3, Number(process.env.SCAN_CONCURRENCY || 2)));

// 스캔 대상 권역 (필요에 따라 배열에서 권역을 빼거나 추가할 수 있습니다)
const REGIONS = [
  {
    id: 'seoul_se',
    subZone: '강남·동남권',
    box: { minLat: 37.460, maxLat: 37.565, minLng: 126.985, maxLng: 127.170 },
    fallbackKeyword: '강남'
  },
  {
    id: 'seoul_sw',
    subZone: '강서·서남권',
    box: { minLat: 37.450, maxLat: 37.575, minLng: 126.800, maxLng: 126.980 },
    fallbackKeyword: '영등포'
  },
  {
    id: 'seoul_nw',
    subZone: '도심·서북권',
    box: { minLat: 37.520, maxLat: 37.645, minLng: 126.875, maxLng: 127.015 },
    fallbackKeyword: '마포'
  },
  {
    id: 'seoul_ne',
    subZone: '동북권',
    box: { minLat: 37.530, maxLat: 37.680, minLng: 127.015, maxLng: 127.110 },
    fallbackKeyword: '성수'
  },
  {
    id: 'gimpo',
    subZone: '김포시(하성면 포함)',
    box: { minLat: 37.590, maxLat: 37.730, minLng: 126.535, maxLng: 126.780 },
    fallbackKeyword: '김포',
    anchors: [
      { label: '김포 하성면 중심', queryLocation: '하성', lat: 37.7124, lng: 126.6314 },
      { label: '김포 장기·운양', queryLocation: '장기동', lat: 37.6480, lng: 126.6780 },
      { label: '김포 구래·마산', queryLocation: '구래', lat: 37.6462, lng: 126.6254 }
    ]
  },
  {
    id: 'ilsan',
    subZone: '일산·고양',
    box: { minLat: 37.620, maxLat: 37.705, minLng: 126.725, maxLng: 126.905 },
    fallbackKeyword: '일산'
  },
  {
    id: 'paju',
    subZone: '파주시',
    box: { minLat: 37.700, maxLat: 37.860, minLng: 126.710, maxLng: 126.810 },
    fallbackKeyword: '파주'
  },
  {
    id: 'incheon',
    subZone: '인천시',
    box: { minLat: 37.380, maxLat: 37.615, minLng: 126.620, maxLng: 126.750 },
    fallbackKeyword: '인천'
  }
];

// 자동 스캔할 위시리스트 (원하는 위스키를 자유롭게 추가/수정하세요)
const WISHLIST = [
  { id: 'w_mac18', name: '디앤피)맥캘란쉐리18년700ML', keyword: '맥캘란쉐리18년', itemCode: '', targetPrice: 420000 },
  { id: 'w_mac110', name: '맥캘란셰리오크110프루프', keyword: '맥캘란셰리오크110프루프', itemCode: '', targetPrice: 380000 },
  { id: 'w_jw_green', name: '조니워커 그린', keyword: '조니워커그린', itemCode: '5000267134710', targetPrice: 75000 },
  { id: 'w_bal_glen', name: '발렌타인 글렌버기 12년', keyword: '발렌타인글렌버기', itemCode: '5000299628423', targetPrice: 65000 },
  { id: 'w_glenl', name: '글렌리벳 12년', keyword: '글렌리벳', itemCode: '', targetPrice: 80000 },
  { id: 'w_bal12', name: '발베니 12년', keyword: '발베니', itemCode: '', targetPrice: 105000 },
  { id: 'w_hibiki', name: '히비키', keyword: '히비키', itemCode: '', targetPrice: 140000 },
  { id: 'w_wt101', name: '와일드터키 101', keyword: '와일드터키101', itemCode: '', targetPrice: 55000 }
];

const CUSTOM_PINS = ['김포하성점'];

const ctx = {
  sessionId: null,
  reqId: 1,
  toolSchemas: {},
  blockedInvKeys: [],
  maxStoreLimit: 20,
  storeMap: {}
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function cleanProductName(raw) {
  if (!raw) return '';
  return String(raw)
    .replace(/^[^)\]]*[\)\]]\s*/g, '')
    .replace(/^(특화|기획|한정|행사|신상|단독|GS25|GS|PB|디앤피)\s*[\)\]\-:]?\s*/gi, '')
    .replace(/[\[\(][^\]\)]*[\]\)]/g, ' ')
    .replace(/\b\d+(\.\d+)?\s*(ml|mL|ML|l|L|도|%)\b/gi, ' ')
    .replace(/\d+(ml|ML|L)/gi, ' ')
    .replace(/[^\w가-힣\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function buildSafeKeyword(wishOrText) {
  if (typeof wishOrText === 'string') {
    const cleaned = cleanProductName(wishOrText) || wishOrText.replace(/[^\w가-힣\s]/g, ' ').trim();
    return cleaned.length > 0 ? cleaned.slice(0, 40) : '위스키';
  }
  const candidates = [
    wishOrText?.keyword,
    cleanProductName(wishOrText?.name),
    cleanProductName(wishOrText?.keyword),
    wishOrText?.name
  ];
  for (const c of candidates) {
    if (typeof c === 'string') {
      const trimmed = c.replace(/[^\w가-힣\s]/g, ' ').replace(/\s+/g, ' ').trim();
      if (trimmed.length > 0) return trimmed.slice(0, 40);
    }
  }
  return '위스키';
}

function parseMcpResponseBody(rawText) {
  const trimmed = String(rawText || '').trim();
  if (!trimmed) return {};
  try {
    return JSON.parse(trimmed);
  } catch (_) {
    const lines = trimmed.split(/\r?\n/);
    let lastParsed = null;
    for (const line of lines) {
      if (line.startsWith('data:')) {
        const jsonPart = line.slice(5).trim();
        if (!jsonPart || jsonPart === '[DONE]') continue;
        try {
          lastParsed = JSON.parse(jsonPart);
        } catch (_) {}
      }
    }
    if (lastParsed) return lastParsed;
    throw new Error(`응답 JSON 파싱 실패: ${trimmed.slice(0, 140)}`);
  }
}

function unwrapToolPayload(rpcBody) {
  if (!rpcBody || typeof rpcBody !== 'object') return {};
  if (rpcBody.error) {
    throw new Error(rpcBody.error.message || JSON.stringify(rpcBody.error));
  }
  const result = rpcBody.result !== undefined ? rpcBody.result : rpcBody;
  if (result && result.isError) {
    let errMsg = result.message || 'MCP 도구 실행 오류';
    if (Array.isArray(result.content)) {
      const tBlock = result.content.find((b) => b && b.type === 'text' && typeof b.text === 'string');
      if (tBlock && tBlock.text.trim()) errMsg = tBlock.text.trim();
    }
    throw new Error(errMsg);
  }
  if (result && result.structuredContent && typeof result.structuredContent === 'object') {
    return result.structuredContent;
  }
  if (result && Array.isArray(result.content)) {
    for (const block of result.content) {
      if (block && block.type === 'text' && typeof block.text === 'string') {
        if (/^MCP error\b/i.test(block.text.trim())) {
          throw new Error(block.text.trim());
        }
        try {
          return JSON.parse(block.text);
        } catch (_) {
          return { rawText: block.text };
        }
      }
    }
  }
  return result && typeof result === 'object' ? result : {};
}

async function sendJsonRpc(method, params = {}) {
  const id = ctx.reqId++;
  const headers = {
    'Content-Type': 'application/json',
    'Accept': 'application/json, text/event-stream'
  };
  if (ctx.sessionId) headers['mcp-session-id'] = ctx.sessionId;

  const resp = await fetch(MCP_ENDPOINT, {
    method: 'POST',
    headers,
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params })
  });

  const sid = resp.headers.get('mcp-session-id') || resp.headers.get('Mcp-Session-Id');
  if (sid) ctx.sessionId = sid;

  const text = await resp.text();
  if (!resp.ok) {
    throw new Error(`HTTP ${resp.status}: ${text.slice(0, 160)}`);
  }
  return parseMcpResponseBody(text);
}

async function initMcp() {
  const initRes = await sendJsonRpc('initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'whisky-radar-github-actions', version: '11.0.0' }
  });
  if (initRes.error) {
    throw new Error(initRes.error.message || 'MCP 초기화 실패');
  }
  try {
    await fetch(MCP_ENDPOINT, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json, text/event-stream',
        ...(ctx.sessionId ? { 'mcp-session-id': ctx.sessionId } : {})
      },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })
    });
  } catch (_) {}

  try {
    const listRes = await sendJsonRpc('tools/list', {});
    const tools = listRes?.result?.tools || listRes?.tools || [];
    if (Array.isArray(tools)) {
      ctx.toolSchemas = {};
      for (const t of tools) {
        if (t && t.name) ctx.toolSchemas[t.name] = t.inputSchema || {};
      }
    }
  } catch (_) {}

  console.log('[MCP] 연결 완료:', MCP_ENDPOINT, 'sessionId:', ctx.sessionId || 'stateless');
}

async function callTool(toolName, rawArgs = {}, retries = 1) {
  const args = { ...(rawArgs || {}) };
  if ('keyword' in args) args.keyword = buildSafeKeyword(args.keyword);

  let lastErr = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const rpcRes = await sendJsonRpc('tools/call', { name: toolName, arguments: args });
      if (rpcRes.error && rpcRes.error.code === -32001) {
        ctx.sessionId = null;
        await initMcp();
        throw new Error('세션 갱신 필요');
      }
      return unwrapToolPayload(rpcRes);
    } catch (err) {
      lastErr = err;
      if (attempt < retries) await sleep(600 * (attempt + 1));
    }
  }
  throw lastErr || new Error(`${toolName} 호출 실패`);
}

function extractProductArray(res) {
  if (!res) return [];
  if (Array.isArray(res)) return res;
  const candidates = [
    res.products, res.items, res.list, res.results,
    res.data?.products, res.data?.items, res.result?.products, res.result?.items
  ];
  for (const list of candidates) {
    if (Array.isArray(list) && list.length > 0) return list;
  }
  return [];
}

function extractProductName(item, fallback = '') {
  if (!item || typeof item !== 'object') return fallback;
  for (const k of ['name', 'productName', 'itemName', 'goodsName', 'prdtNm', 'title']) {
    if (typeof item[k] === 'string' && item[k].trim()) return item[k].trim();
  }
  return fallback;
}

function extractStoresFromResponse(res) {
  if (!res) return [];
  if (Array.isArray(res)) return res;
  if (typeof res !== 'object') return [];
  const candidates = [
    res.inventory?.stores, res.inventory?.inStockStores, res.inventory?.items, res.inventory?.list,
    res.stores, res.inStockStores, res.branches,
    res.data?.stores, res.data?.inStockStores, res.data?.inventory?.stores, res.data?.list,
    res.result?.stores, res.result?.inventory?.stores, res.result?.list,
    res.items, res.list
  ];
  for (const list of candidates) {
    if (Array.isArray(list) && list.length > 0) return list;
  }
  return [];
}

function parseNumericQty(val) {
  if (val === undefined || val === null || val === '') return null;
  if (typeof val === 'number') return Number.isFinite(val) ? Math.round(val) : null;
  if (typeof val === 'boolean') return val ? 1 : 0;
  if (typeof val === 'string') {
    const t = val.trim();
    if (!t) return null;
    const m = t.match(/\d+/);
    if (m) return parseInt(m[0], 10);
    if (/재고\s*있음|보유|가능|in\s*stock/i.test(t) && !/없음|품절|불가/i.test(t)) return 1;
    return 0;
  }
  if (typeof val === 'object') {
    for (const nk of ['realStockQuantity', 'stockQuantity', 'quantity', 'qty', 'count', 'stock', 'remainQty', 'available']) {
      if (nk in val) {
        const p = parseNumericQty(val[nk]);
        if (p !== null) return p;
      }
    }
  }
  return null;
}

function extractStockQty(st) {
  if (!st || typeof st !== 'object') return 0;
  const keys = [
    'realStockQuantity', 'stockQuantity', 'realStockQty', 'stockQty',
    'realStock', 'availableStock', 'availableQty', 'remainQty',
    'stock', 'qty', 'quantity', 'count'
  ];
  for (const k of keys) {
    if (k in st) {
      const p = parseNumericQty(st[k]);
      if (p !== null) return p;
    }
  }
  if (st.inStock === true || st.hasStock === true || st.isStock === true) return 1;
  return 0;
}

function buildValidCheckInventoryArgs(service, keyword, storeKeyword, itemCode, desiredLimit = 20, coords = null) {
  const schemaProps = ctx.toolSchemas?.check_inventory?.properties || null;
  const blocked = new Set(ctx.blockedInvKeys || []);
  const safeKw = buildSafeKeyword(keyword);
  const safeStoreKw = String(storeKeyword || '').trim();
  const cappedLimit = Math.max(10, Math.min(desiredLimit || 20, ctx.maxStoreLimit || 20));
  const hasCoords = Boolean(coords && Number.isFinite(Number(coords.lat)) && Number.isFinite(Number(coords.lng)));

  const args = {};
  let usedCoords = false;

  if (!schemaProps || Object.keys(schemaProps).length === 0) {
    if (!blocked.has('service')) args.service = service || 'gs25';
    if (!blocked.has('keyword')) args.keyword = safeKw;
    if (hasCoords && !blocked.has('lat') && !blocked.has('lng')) {
      args.lat = Number(coords.lat);
      args.lng = Number(coords.lng);
      usedCoords = true;
    } else if (hasCoords && !blocked.has('latitude') && !blocked.has('longitude')) {
      args.latitude = Number(coords.lat);
      args.longitude = Number(coords.lng);
      usedCoords = true;
    }
    if (!usedCoords && safeStoreKw) {
      if (!blocked.has('storeKeyword')) args.storeKeyword = safeStoreKw;
      else if (!blocked.has('query')) args.query = safeStoreKw;
    }
    if (!blocked.has('storeLimit')) args.storeLimit = cappedLimit;
    if (itemCode && !blocked.has('itemCode')) args.itemCode = String(itemCode).trim();
    return args;
  }

  if ('service' in schemaProps && !blocked.has('service')) args.service = service || 'gs25';
  if ('keyword' in schemaProps && !blocked.has('keyword')) args.keyword = safeKw;

  if (hasCoords) {
    if ('lat' in schemaProps && 'lng' in schemaProps && !blocked.has('lat') && !blocked.has('lng')) {
      args.lat = Number(coords.lat);
      args.lng = Number(coords.lng);
      usedCoords = true;
    } else if ('latitude' in schemaProps && 'longitude' in schemaProps && !blocked.has('latitude') && !blocked.has('longitude')) {
      args.latitude = Number(coords.lat);
      args.longitude = Number(coords.lng);
      usedCoords = true;
    }
  }

  if (!usedCoords && safeStoreKw) {
    if ('storeKeyword' in schemaProps && !blocked.has('storeKeyword')) args.storeKeyword = safeStoreKw;
    else if ('query' in schemaProps && !blocked.has('query')) args.query = safeStoreKw;
    else if ('location' in schemaProps && !blocked.has('location')) args.location = safeStoreKw;
  }

  if ('storeLimit' in schemaProps && !blocked.has('storeLimit')) {
    const maxLim = Number(schemaProps.storeLimit?.maximum);
    args.storeLimit = Number.isFinite(maxLim) && maxLim > 0 ? Math.min(cappedLimit, maxLim) : cappedLimit;
  } else if ('limit' in schemaProps && !blocked.has('limit')) {
    const maxLim = Number(schemaProps.limit?.maximum);
    args.limit = Number.isFinite(maxLim) && maxLim > 0 ? Math.min(cappedLimit, maxLim) : cappedLimit;
  }

  if (itemCode && 'itemCode' in schemaProps && !blocked.has('itemCode')) {
    args.itemCode = String(itemCode).trim();
  }
  return args;
}

async function callCheckInventorySmart(service, keyword, storeKeyword, itemCode, desiredLimit = 20, coords = null) {
  let lastErr = null;
  let currentLimit = Math.min(desiredLimit || 20, ctx.maxStoreLimit || 20);
  for (let attempt = 0; attempt < 4; attempt++) {
    const args = buildValidCheckInventoryArgs(service, keyword, storeKeyword, itemCode, currentLimit, coords);
    try {
      const payload = await callTool('check_inventory', args, 1);
      const usedLimit = Number(args.storeLimit ?? args.limit ?? currentLimit) || currentLimit;
      return { payload, args, usedLimit };
    } catch (err) {
      lastErr = err;
      const msg = String(err?.message || err || '');
      if (/Unrecognized key/i.test(msg)) {
        const matches = [...msg.matchAll(/"([^"]+)"/g)].map((m) => m[1]).filter(Boolean);
        if (matches.length > 0) {
          for (const k of matches) {
            if (!ctx.blockedInvKeys.includes(k)) ctx.blockedInvKeys.push(k);
          }
          continue;
        }
      }
      const maxMatch = msg.match(/(?:less than or equal to|<=|maximum|최대)\s*(\d+)/i);
      if (maxMatch && /limit/i.test(msg)) {
        const parsedMax = parseInt(maxMatch[1], 10);
        if (Number.isFinite(parsedMax) && parsedMax >= 5 && parsedMax < currentLimit) {
          ctx.maxStoreLimit = parsedMax;
          currentLimit = parsedMax;
          continue;
        }
      }
      throw err;
    }
  }
  throw lastErr || new Error('check_inventory 호출 실패');
}

function isNameStrongMatch(wish, candidateName) {
  const target = buildSafeKeyword(wish).toLowerCase().replace(/\s+/g, '');
  const cand = cleanProductName(candidateName).toLowerCase().replace(/\s+/g, '');
  if (!target || !cand) return false;
  if (cand.includes(target) || target.includes(cand)) return true;
  const targetNums = target.match(/\d+/g) || [];
  const candNums = cand.match(/\d+/g) || [];
  for (const n of targetNums) {
    if (n.length >= 2 && !candNums.includes(n)) return false;
  }
  const words = buildSafeKeyword(wish).toLowerCase().split(/\s+/).filter((t) => t.length >= 2);
  if (words.length === 0) return false;
  const matched = words.filter((w) => cand.includes(w)).length;
  return matched >= Math.ceil(words.length * 0.6);
}

async function resolveItemCodes() {
  for (const w of WISHLIST) {
    if (w.itemCode && String(w.itemCode).trim()) continue;
    try {
      const res = await callTool('search_products', { service: 'gs25', keyword: buildSafeKeyword(w), limit: 8 }, 0);
      const items = extractProductArray(res);
      const matched = items.find((it) => isNameStrongMatch(w, extractProductName(it, '')));
      if (matched) {
        const code = String(matched.itemCode || matched.code || matched.sku || '').trim();
        if (code) {
          w.itemCode = code;
          console.log(`[ITEM_CODE] ${w.name} -> ${code}`);
        }
      }
    } catch (_) {}
    await sleep(120);
  }
}

function detectRegionId(text, fallbackRegionId = 'gimpo') {
  const t = String(text || '');
  if (/김포|하성|장기|운양|마산|구래|사우|풍무|고촌|통진|양촌|대곶|월곶|걸포|북변|감정/.test(t)) return 'gimpo';
  if (/일산|고양|정발산|백석|대화|탄현|화정|삼송|풍동|향동/.test(t)) return 'ilsan';
  if (/파주|운정|야당|금촌|문산|교하|조리/.test(t)) return 'paju';
  if (/인천|검단|청라|검암|계양|계산|부평|구월|송도|주안|영종/.test(t)) return 'incheon';
  if (/강남|역삼|삼성|선정릉|논현|압구정|청담|대치|개포|서초|반포|방배|양재|송파|잠실|석촌|문정|위례|강동|천호|길동|암사|고덕/.test(t)) return 'seoul_se';
  if (/강서|마곡|화곡|등촌|방화|양천|목동|신정|영등포|여의도|당산|구로|개봉|금천|가산|관악|신림|봉천|동작|사당|상도/.test(t)) return 'seoul_sw';
  if (/종로|혜화|중구|명동|신당|용산|한남|효창|마포|합정|공덕|망원|상암|서대문|신촌|홍제|연희|은평|불광|응암|구파발/.test(t)) return 'seoul_nw';
  if (/성동|성수|왕십리|광진|자양|구의|동대문|전농|장안동|중랑|면목|신내|성북|길음|안암|장위|강북|수유|미아|도봉|창동|방학|노원|상계|공릉/.test(t)) return 'seoul_ne';
  return fallbackRegionId;
}

function isValidKoreaCoord(lat, lng) {
  return Number.isFinite(lat) && Number.isFinite(lng) && lat >= 33 && lat <= 39 && lng >= 124 && lng <= 132;
}

function extractStoreCoords(st, point) {
  const latCands = [st?.latitude, st?.lat, st?.y, st?.storeLat, st?.gpsLat, st?.location?.lat];
  const lngCands = [st?.longitude, st?.lng, st?.x, st?.storeLng, st?.gpsLng, st?.location?.lng];
  for (let i = 0; i < latCands.length; i++) {
    const la = Number(latCands[i]);
    const ln = Number(lngCands[i]);
    if (isValidKoreaCoord(la, ln)) return { lat: la, lng: ln, isApprox: false };
  }
  const pLat = Number(point?.lat);
  const pLng = Number(point?.lng);
  if (isValidKoreaCoord(pLat, pLng)) return { lat: pLat, lng: pLng, isApprox: true };
  return { lat: null, lng: null, isApprox: true };
}

function generateRegionGridPoints(region, stepKm = 3.0) {
  const safeStep = Math.max(1.5, Math.min(5.0, Number(stepKm) || 3.0));
  const dLat = safeStep / 111.32;
  const dLng = safeStep / 88.3;
  const { minLat, maxLat, minLng, maxLng } = region.box;
  const points = [];
  let row = 0;

  for (let lat = minLat; lat <= maxLat + dLat * 0.25; lat += dLat) {
    row++;
    let col = 0;
    const clampedLat = Math.min(lat, maxLat);
    for (let lng = minLng; lng <= maxLng + dLng * 0.25; lng += dLng) {
      col++;
      const clampedLng = Math.min(lng, maxLng);
      points.push({
        label: `${region.subZone} 격자(${row}-${col})`,
        queryLocation: region.fallbackKeyword || region.subZone,
        lat: Number(clampedLat.toFixed(5)),
        lng: Number(clampedLng.toFixed(5)),
        stepLat: dLat,
        stepLng: dLng,
        isGrid: true,
        regionId: region.id
      });
    }
  }
  if (Array.isArray(region.anchors)) {
    for (const anc of region.anchors) {
      points.push({
        label: anc.label,
        queryLocation: anc.queryLocation,
        lat: anc.lat,
        lng: anc.lng,
        stepLat: dLat * 0.8,
        stepLng: dLng * 0.8,
        isGrid: true,
        regionId: region.id
      });
    }
  }
  return points;
}

function ingestInventoryResult(payload, wish, point) {
  const prodName = extractProductName(payload?.product, wish.name) || wish.name;
  const stores = extractStoresFromResponse(payload);
  for (const st of stores) {
    const qty = extractStockQty(st);
    if (qty <= 0) continue;

    const storeName = String(st.storeName || st.name || st.branchName || st.storeNm || st.shopName || 'GS25 매장').trim();
    const address = String(st.address || st.addr || st.roadAddress || st.roadAddr || st.jibunAddress || point.label || '').trim();
    const rawCode = st.storeCode ?? st.code ?? st.storeId ?? st.branchCode ?? st.id;
    const code = rawCode !== undefined && rawCode !== null && String(rawCode).trim() !== ''
      ? String(rawCode).trim()
      : `${storeName}_${address}`;

    const props = Array.isArray(st.propertyNames) ? st.propertyNames : [];
    const isLiquorSpecial = props.some((p) => String(p).includes('양주') || String(p).includes('와인특화'));
    const hasWine25 = props.some((p) => String(p).includes('와인25'));
    const coordsInfo = extractStoreCoords(st, point);

    if (!ctx.storeMap[code]) {
      ctx.storeMap[code] = {
        storeCode: code,
        storeName,
        address,
        phone: String(st.phone || st.tel || st.phoneNumber || '').trim(),
        lat: coordsInfo.lat,
        lng: coordsInfo.lng,
        isApproxCoord: coordsInfo.isApprox,
        isLiquorSpecial,
        hasWine25,
        regionId: detectRegionId(`${address} ${point.label}`, point.regionId),
        items: {}
      };
    } else {
      if (!coordsInfo.isApprox && coordsInfo.lat !== null && coordsInfo.lng !== null) {
        ctx.storeMap[code].lat = coordsInfo.lat;
        ctx.storeMap[code].lng = coordsInfo.lng;
        ctx.storeMap[code].isApproxCoord = false;
      }
      if (isLiquorSpecial) ctx.storeMap[code].isLiquorSpecial = true;
      if (hasWine25) ctx.storeMap[code].hasWine25 = true;
    }

    const existing = ctx.storeMap[code].items[wish.id];
    const mergedQty = existing ? Math.max(Number(existing.qty) || 0, qty) : qty;
    ctx.storeMap[code].items[wish.id] = {
      wishId: wish.id,
      wishName: wish.name,
      productName: prodName,
      qty: mergedQty,
      targetPrice: wish.targetPrice
    };
  }
}

async function executeTask(wish, point) {
  const kw = buildSafeKeyword(wish);
  const locationQuery = String(point.queryLocation || point.label || '서울').trim();
  const coords = point.isGrid && Number.isFinite(point.lat) && Number.isFinite(point.lng)
    ? { lat: point.lat, lng: point.lng }
    : null;

  const { payload, args, usedLimit } = await callCheckInventorySmart(
    'gs25', kw, locationQuery, wish.itemCode, ctx.maxStoreLimit, coords
  );
  const stores = extractStoresFromResponse(payload);
  ingestInventoryResult(payload, wish, point);

  // 포화 격자 4분할 정밀 스캔
  const usedCoordParam = ('lat' in args) || ('latitude' in args);
  if (usedCoordParam && coords && stores.length >= usedLimit && point.stepLat && point.stepLng) {
    const qLat = point.stepLat * 0.25;
    const qLng = point.stepLng * 0.25;
    const subOffsets = [
      { tag: 'NW', lat: coords.lat + qLat, lng: coords.lng - qLng },
      { tag: 'NE', lat: coords.lat + qLat, lng: coords.lng + qLng },
      { tag: 'SW', lat: coords.lat - qLat, lng: coords.lng - qLng },
      { tag: 'SE', lat: coords.lat - qLat, lng: coords.lng + qLng }
    ];
    for (const sub of subOffsets) {
      try {
        const subCoords = { lat: Number(sub.lat.toFixed(5)), lng: Number(sub.lng.toFixed(5)) };
        const subRes = await callCheckInventorySmart('gs25', kw, locationQuery, wish.itemCode, ctx.maxStoreLimit, subCoords);
        ingestInventoryResult(subRes.payload, wish, { ...point, label: `${point.label} > ${sub.tag}` });
      } catch (_) {}
      await sleep(140);
    }
  }
}

async function main() {
  const startedAt = Date.now();
  await initMcp();
  await resolveItemCodes();

  const points = [];
  for (const r of REGIONS) {
    points.push(...generateRegionGridPoints(r, GRID_STEP_KM));
  }
  for (const pin of CUSTOM_PINS) {
    points.push({
      label: `${pin} (커스텀 핀)`,
      queryLocation: pin,
      isGrid: false,
      regionId: detectRegionId(pin, 'gimpo')
    });
  }

  const tasks = [];
  for (const wish of WISHLIST) {
    for (const pt of points) {
      tasks.push({ wish, point: pt });
    }
  }

  console.log(`[SCAN] 총 ${tasks.length}개 작업 시작 (위시 ${WISHLIST.length}종 × ${points.length}포인트, 동시성 ${CONCURRENCY})`);

  let cursor = 0;
  let success = 0;
  const retryQueue = [];

  async function worker() {
    while (true) {
      const idx = cursor++;
      if (idx >= tasks.length) break;
      const task = tasks[idx];
      try {
        await executeTask(task.wish, task.point);
        success++;
      } catch (err) {
        retryQueue.push(task);
      }
      if (idx % 50 === 0) {
        console.log(`[PROGRESS] ${idx + 1}/${tasks.length} (탐지 매장 ${Object.keys(ctx.storeMap).length}개)`);
      }
      await sleep(160);
    }
  }

  await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));

  // 1차 실패 포인트 자동 재시도
  if (retryQueue.length > 0) {
    console.log(`[RETRY] 실패 ${retryQueue.length}건 재시도 중...`);
    await sleep(1000);
    for (const task of retryQueue) {
      try {
        await executeTask(task.wish, task.point);
        success++;
      } catch (err) {
        console.warn(`[FAIL] ${task.wish.name} @ ${task.point.label}:`, err.message || String(err));
      }
      await sleep(250);
    }
  }

  const finishedAt = Date.now();
  const stores = Object.values(ctx.storeMap);
  const totalBottles = stores.reduce(
    (sum, st) => sum + Object.values(st.items || {}).reduce((s, it) => s + (Number(it.qty) || 0), 0),
    0
  );

  const snapshot = {
    version: '11.0',
    lastScanAt: finishedAt,
    updatedAt: finishedAt,
    updatedIso: new Date(finishedAt).toISOString(),
    meta: {
      durationSec: Math.round((finishedAt - startedAt) / 1000),
      gridStepKm: GRID_STEP_KM,
      totalTasks: tasks.length,
      successTasks: success,
      totalStores: stores.length,
      totalBottles
    },
    storeMap: ctx.storeMap
  };

  const outPath = path.resolve(process.cwd(), 'snapshot.json');
  await fs.writeFile(outPath, JSON.stringify(snapshot, null, 2), 'utf8');
  console.log(`[DONE] snapshot.json 저장 완료 -> ${stores.length}개 매장, ${totalBottles}병 (${snapshot.meta.durationSec}초 소요)`);
}

main().catch((err) => {
  console.error('[FATAL]', err);
  process.exit(1);
});
