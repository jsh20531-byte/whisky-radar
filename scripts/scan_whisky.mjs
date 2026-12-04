/**
 * GS25 위스키 재고 초정밀 2.0km 격자 스캔 스크립트 (HTML v11 MCP 프로토콜·포화 4분할 동일 적용)
 * 실행: node scripts/scan_whisky.mjs
 */
import fs from "node:fs/promises";
import path from "node:path";

const MCP_ENDPOINT = process.env.GS25_MCP_ENDPOINT || "https://mcp.aka.page/mcp";
const GRID_STEP_KM = 2.0;
const MAX_STORE_LIMIT = 20;
const STEP_DELAY_MS = 220;

const REGIONS = [
  {
    id: "seoul_se",
    group: "seoul",
    subZone: "강남·동남권",
    label: "서울 강남·동남권",
    box: { minLat: 37.460, maxLat: 37.565, minLng: 126.985, maxLng: 127.170 },
    fallbackKeyword: "강남"
  },
  {
    id: "seoul_sw",
    group: "seoul",
    subZone: "강서·서남권",
    label: "서울 강서·서남권",
    box: { minLat: 37.450, maxLat: 37.575, minLng: 126.800, maxLng: 126.980 },
    fallbackKeyword: "영등포"
  },
  {
    id: "seoul_nw",
    group: "seoul",
    subZone: "도심·서북권",
    label: "서울 도심·서북권",
    box: { minLat: 37.520, maxLat: 37.645, minLng: 126.875, maxLng: 127.015 },
    fallbackKeyword: "마포"
  },
  {
    id: "seoul_ne",
    group: "seoul",
    subZone: "동북권",
    label: "서울 동북권",
    box: { minLat: 37.530, maxLat: 37.680, minLng: 127.015, maxLng: 127.110 },
    fallbackKeyword: "성수"
  },
  {
    id: "gimpo",
    group: "gimpo",
    subZone: "김포시(하성면 포함)",
    label: "김포시 (하성면 포함)",
    box: { minLat: 37.590, maxLat: 37.730, minLng: 126.535, maxLng: 126.780 },
    fallbackKeyword: "김포",
    anchors: [
      { label: "김포 하성면 중심", queryLocation: "하성", lat: 37.7124, lng: 126.6314 },
      { label: "김포 장기·운양", queryLocation: "장기동", lat: 37.6480, lng: 126.6780 },
      { label: "김포 구래·마산", queryLocation: "구래", lat: 37.6462, lng: 126.6254 }
    ]
  },
  {
    id: "ilsan",
    group: "ilsan",
    subZone: "일산·고양",
    label: "일산·고양",
    box: { minLat: 37.620, maxLat: 37.705, minLng: 126.725, maxLng: 126.905 },
    fallbackKeyword: "일산"
  },
  {
    id: "paju",
    group: "paju",
    subZone: "파주시",
    label: "파주시",
    box: { minLat: 37.700, maxLat: 37.860, minLng: 126.710, maxLng: 126.810 },
    fallbackKeyword: "파주"
  },
  {
    id: "incheon",
    group: "incheon",
    subZone: "인천시",
    label: "인천시",
    box: { minLat: 37.380, maxLat: 37.615, minLng: 126.620, maxLng: 126.750 },
    fallbackKeyword: "인천"
  }
];

const DEFAULT_WISHLIST = [
  { id: "w_mac18", name: "디앤피)맥캘란쉐리18년700ML", keyword: "맥캘란쉐리18년", itemCode: "", enabled: true, targetPrice: 420000 },
  { id: "w_mac110", name: "맥캘란셰리오크110프루프", keyword: "맥캘란셰리오크110프루프", itemCode: "", enabled: true, targetPrice: 380000 },
  { id: "w_jw_green", name: "조니워커 그린", keyword: "조니워커그린", itemCode: "5000267134710", enabled: true, targetPrice: 75000 },
  { id: "w_bal_glen", name: "발렌타인 글렌버기 12년", keyword: "발렌타인글렌버기", itemCode: "5000299628423", enabled: true, targetPrice: 65000 },
  { id: "w_glenl", name: "글렌리벳 12년", keyword: "글렌리벳", itemCode: "", enabled: true, targetPrice: 80000 },
  { id: "w_bal12", name: "발베니 12년", keyword: "발베니", itemCode: "", enabled: true, targetPrice: 105000 },
  { id: "w_hibiki", name: "히비키", keyword: "히비키", itemCode: "", enabled: true, targetPrice: 140000 },
  { id: "w_wt101", name: "와일드터키 101", keyword: "와일드터키101", itemCode: "", enabled: true, targetPrice: 55000 }
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function cleanProductName(raw) {
  if (!raw) return "";
  return String(raw)
    .replace(/^[^)\]]*[\)\]]\s*/g, "")
    .replace(/^(특화|기획|한정|행사|신상|단독|GS25|GS|PB|디앤피)\s*[\)\]\-:]?\s*/gi, "")
    .replace(/[\[\(][^\]\)]*[\]\)]/g, " ")
    .replace(/\b\d+(\.\d+)?\s*(ml|mL|ML|l|L|도|%)\b/gi, " ")
    .replace(/\d+(ml|ML|L)/gi, " ")
    .replace(/[^\w가-힣\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function buildSafeKeyword(wishOrText) {
  if (typeof wishOrText === "string") {
    const cleaned = cleanProductName(wishOrText) || wishOrText.replace(/[^\w가-힣\s]/g, " ").trim();
    return cleaned.length > 0 ? cleaned.slice(0, 40) : "위스키";
  }
  const candidates = [
    wishOrText?.keyword,
    cleanProductName(wishOrText?.name),
    cleanProductName(wishOrText?.keyword),
    wishOrText?.name
  ];
  for (const c of candidates) {
    if (typeof c === "string") {
      const trimmed = c.replace(/[^\w가-힣\s]/g, " ").replace(/\s+/g, " ").trim();
      if (trimmed.length > 0) return trimmed.slice(0, 40);
    }
  }
  return "위스키";
}

function detectRegionId(text, fallbackRegionId = "gimpo") {
  const t = String(text || "");
  if (/김포|하성|장기|운양|마산|구래|사우|풍무|고촌|통진|양촌|대곶|월곶|걸포|북변|감정/.test(t)) return "gimpo";
  if (/일산|고양|정발산|백석|대화|탄현|화정|삼송|풍동|향동/.test(t)) return "ilsan";
  if (/파주|운정|야당|금촌|문산|교하|조리/.test(t)) return "paju";
  if (/인천|검단|청라|검암|계양|계산|부평|구월|송도|주안|영종/.test(t)) return "incheon";
  if (/강남|역삼|삼성|선정릉|논현|압구정|청담|대치|개포|서초|반포|방배|양재|송파|잠실|석촌|문정|위례|강동|천호|길동|암사|고덕/.test(t)) return "seoul_se";
  if (/강서|마곡|화곡|등촌|방화|양천|목동|신정|영등포|여의도|당산|구로|개봉|금천|가산|관악|신림|봉천|동작|사당|상도/.test(t)) return "seoul_sw";
  if (/종로|혜화|중구|명동|신당|용산|한남|효창|마포|합정|공덕|망원|상암|서대문|신촌|홍제|연희|은평|불광|응암|구파발/.test(t)) return "seoul_nw";
  if (/성동|성수|왕십리|광진|자양|구의|동대문|전농|장안동|중랑|면목|신내|성북|길음|안암|장위|강북|수유|미아|도봉|창동|방학|노원|상계|공릉/.test(t)) return "seoul_ne";
  return fallbackRegionId;
}

function isValidKoreaCoord(lat, lng) {
  return Number.isFinite(lat) && Number.isFinite(lng) && lat >= 33 && lat <= 39 && lng >= 124 && lng <= 132;
}

function extractStoreCoords(st, point) {
  const latCandidates = [st?.latitude, st?.lat, st?.y, st?.storeLat, st?.gpsLat, st?.location?.lat];
  const lngCandidates = [st?.longitude, st?.lng, st?.x, st?.storeLng, st?.gpsLng, st?.location?.lng];
  for (let i = 0; i < latCandidates.length; i++) {
    const la = Number(latCandidates[i]);
    const ln = Number(lngCandidates[i]);
    if (isValidKoreaCoord(la, ln)) {
      return { lat: la, lng: ln, isApprox: false };
    }
  }
  const pLat = Number(point?.lat);
  const pLng = Number(point?.lng);
  if (isValidKoreaCoord(pLat, pLng)) {
    return { lat: pLat, lng: pLng, isApprox: true };
  }
  return { lat: null, lng: null, isApprox: true };
}

function generateRegionGridPoints(region, stepKm = GRID_STEP_KM) {
  if (!region || !region.box) return [];
  const safeStep = Math.max(1.5, Math.min(5.0, Number(stepKm) || 2.0));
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

function parseMcpResponseBody(rawText) {
  const trimmed = String(rawText || "").trim();
  if (!trimmed) return {};
  try {
    return JSON.parse(trimmed);
  } catch (_) {
    const lines = trimmed.split(/\r?\n/);
    let lastParsed = null;
    for (const line of lines) {
      if (line.startsWith("data:")) {
        const jsonPart = line.slice(5).trim();
        if (!jsonPart || jsonPart === "[DONE]") continue;
        try {
          lastParsed = JSON.parse(jsonPart);
        } catch (_) {}
      }
    }
    if (lastParsed) return lastParsed;
    throw new Error(`응답 JSON 파싱 실패: ${trimmed.slice(0, 160)}`);
  }
}

function unwrapToolPayload(rpcBody) {
  if (!rpcBody || typeof rpcBody !== "object") return {};
  if (rpcBody.error) {
    throw new Error(rpcBody.error.message || JSON.stringify(rpcBody.error));
  }
  const result = rpcBody.result !== undefined ? rpcBody.result : rpcBody;
  if (result && result.isError) {
    let errMsg = result.message || "MCP 도구 실행 오류";
    if (Array.isArray(result.content)) {
      const tBlock = result.content.find((b) => b && b.type === "text" && typeof b.text === "string");
      if (tBlock && tBlock.text.trim()) errMsg = tBlock.text.trim();
    }
    throw new Error(errMsg);
  }
  if (result && result.structuredContent && typeof result.structuredContent === "object") {
    return result.structuredContent;
  }
  if (result && Array.isArray(result.content)) {
    for (const block of result.content) {
      if (block && block.type === "text" && typeof block.text === "string") {
        const firstText = block.text;
        if (/^MCP error\b/i.test(firstText.trim())) {
          throw new Error(firstText.trim());
        }
        try {
          return JSON.parse(firstText);
        } catch (_) {
          return { rawText: firstText };
        }
      }
    }
  }
  return result && typeof result === "object" ? result : {};
}

class McpClient {
  constructor(endpoint) {
    this.endpoint = endpoint;
    this.sessionId = null;
    this.reqId = 1;
    this.toolSchemas = {};
    this.blockedInvKeys = [];
    this.maxStoreLimit = MAX_STORE_LIMIT;
  }

  async rpc(method, params = {}) {
    const id = this.reqId++;
    const headers = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream"
    };
    if (this.sessionId) {
      headers["mcp-session-id"] = this.sessionId;
    }

    const resp = await fetch(this.endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params })
    });

    const sid = resp.headers.get("mcp-session-id") || resp.headers.get("Mcp-Session-Id");
    if (sid) this.sessionId = sid;

    const text = await resp.text();
    if (!resp.ok) {
      throw new Error(`HTTP ${resp.status}: ${text.slice(0, 180)}`);
    }
    return parseMcpResponseBody(text);
  }

  async connect(force = false) {
    if (this.sessionId && !force) return;
    const initRes = await this.rpc("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "whisky-radar-v11-scanner", version: "11.0.0" }
    });
    if (initRes.error) {
      throw new Error(initRes.error.message || "MCP 초기화 실패");
    }

    try {
      await fetch(this.endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          ...(this.sessionId ? { "mcp-session-id": this.sessionId } : {})
        },
        body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })
      });
    } catch (_) {}

    try {
      const listRes = await this.rpc("tools/list", {});
      const tools = listRes?.result?.tools || listRes?.tools || [];
      if (Array.isArray(tools)) {
        this.toolSchemas = {};
        for (const t of tools) {
          if (t && t.name) this.toolSchemas[t.name] = t.inputSchema || {};
        }
      }
    } catch (_) {}
  }

  async callTool(toolName, rawArgs = {}, retries = 1) {
    const args = { ...(rawArgs || {}) };
    if ("keyword" in args) {
      args.keyword = buildSafeKeyword(args.keyword);
    }

    let lastErr = null;
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        await this.connect(false);
        const rpcRes = await this.rpc("tools/call", { name: toolName, arguments: args });
        if (rpcRes.error && rpcRes.error.code === -32001) {
          this.sessionId = null;
          await this.connect(true);
          throw new Error("세션 갱신 필요");
        }
        return unwrapToolPayload(rpcRes);
      } catch (err) {
        lastErr = err;
        if (attempt < retries) await sleep(600 * (attempt + 1));
      }
    }
    throw lastErr || new Error(`${toolName} 호출 실패`);
  }

  buildCheckInventoryArgs(service, keyword, storeKeyword, itemCode, desiredLimit = 20, coords = null) {
    const schemaProps = this.toolSchemas?.check_inventory?.properties || null;
    const blocked = new Set(this.blockedInvKeys);
    const safeKw = buildSafeKeyword(keyword);
    const safeStoreKw = String(storeKeyword || "").trim();
    const cappedLimit = Math.max(10, Math.min(desiredLimit || 20, this.maxStoreLimit || 20));
    const hasCoords = Boolean(coords && Number.isFinite(Number(coords.lat)) && Number.isFinite(Number(coords.lng)));

    const args = {};
    let usedCoords = false;

    if (!schemaProps || Object.keys(schemaProps).length === 0) {
      if (!blocked.has("service")) args.service = service || "gs25";
      if (!blocked.has("keyword")) args.keyword = safeKw;
      if (hasCoords && !blocked.has("lat") && !blocked.has("lng")) {
        args.lat = Number(coords.lat);
        args.lng = Number(coords.lng);
        usedCoords = true;
      } else if (hasCoords && !blocked.has("latitude") && !blocked.has("longitude")) {
        args.latitude = Number(coords.lat);
        args.longitude = Number(coords.lng);
        usedCoords = true;
      }
      if (!usedCoords && safeStoreKw) {
        if (!blocked.has("storeKeyword")) args.storeKeyword = safeStoreKw;
        else if (!blocked.has("query")) args.query = safeStoreKw;
      }
      if (!blocked.has("storeLimit")) args.storeLimit = cappedLimit;
      if (itemCode && !blocked.has("itemCode")) args.itemCode = String(itemCode).trim();
      return args;
    }

    if ("service" in schemaProps && !blocked.has("service")) args.service = service || "gs25";
    if ("keyword" in schemaProps && !blocked.has("keyword")) args.keyword = safeKw;

    if (hasCoords) {
      if ("lat" in schemaProps && "lng" in schemaProps && !blocked.has("lat") && !blocked.has("lng")) {
        args.lat = Number(coords.lat);
        args.lng = Number(coords.lng);
        usedCoords = true;
      } else if ("latitude" in schemaProps && "longitude" in schemaProps && !blocked.has("latitude") && !blocked.has("longitude")) {
        args.latitude = Number(coords.lat);
        args.longitude = Number(coords.lng);
        usedCoords = true;
      }
    }

    if (!usedCoords && safeStoreKw) {
      if ("storeKeyword" in schemaProps && !blocked.has("storeKeyword")) args.storeKeyword = safeStoreKw;
      else if ("query" in schemaProps && !blocked.has("query")) args.query = safeStoreKw;
      else if ("location" in schemaProps && !blocked.has("location")) args.location = safeStoreKw;
    }

    if ("storeLimit" in schemaProps && !blocked.has("storeLimit")) {
      const maxLim = Number(schemaProps.storeLimit?.maximum);
      args.storeLimit = Number.isFinite(maxLim) && maxLim > 0 ? Math.min(cappedLimit, maxLim) : cappedLimit;
    } else if ("limit" in schemaProps && !blocked.has("limit")) {
      const maxLim = Number(schemaProps.limit?.maximum);
      args.limit = Number.isFinite(maxLim) && maxLim > 0 ? Math.min(cappedLimit, maxLim) : cappedLimit;
    }

    if (itemCode && "itemCode" in schemaProps && !blocked.has("itemCode")) {
      args.itemCode = String(itemCode).trim();
    }

    return args;
  }

  async checkInventorySmart(service, keyword, storeKeyword, itemCode, desiredLimit = 20, coords = null) {
    let lastErr = null;
    let currentLimit = Math.min(desiredLimit || 20, this.maxStoreLimit || 20);
    for (let attempt = 0; attempt < 4; attempt++) {
      const args = this.buildCheckInventoryArgs(service, keyword, storeKeyword, itemCode, currentLimit, coords);
      try {
        const payload = await this.callTool("check_inventory", args, 1);
        const usedLimit = Number(args.storeLimit ?? args.limit ?? currentLimit) || currentLimit;
        return { payload, args, usedLimit };
      } catch (err) {
        lastErr = err;
        const msg = String(err?.message || err || "");
        if (/Unrecognized key/i.test(msg)) {
          const matches = [...msg.matchAll(/"([^"]+)"/g)].map((m) => m[1]).filter(Boolean);
          if (matches.length > 0) {
            for (const k of matches) {
              if (!this.blockedInvKeys.includes(k)) this.blockedInvKeys.push(k);
            }
            continue;
          }
        }
        const maxMatch = msg.match(/(?:less than or equal to|<=|maximum|최대)\s*(\d+)/i);
        if (maxMatch && /limit/i.test(msg)) {
          const parsedMax = parseInt(maxMatch[1], 10);
          if (Number.isFinite(parsedMax) && parsedMax >= 5 && parsedMax < currentLimit) {
            this.maxStoreLimit = parsedMax;
            currentLimit = parsedMax;
            continue;
          }
        }
        if (/storeLimit|limit/i.test(msg) && currentLimit > 10) {
          currentLimit = 10;
          this.maxStoreLimit = currentLimit;
          continue;
        }
        throw err;
      }
    }
    throw lastErr || new Error("check_inventory 호출 실패");
  }
}

function extractProductArray(res) {
  if (!res) return [];
  if (Array.isArray(res)) return res;
  const candidates = [
    res.products, res.items, res.list, res.results, res.compareList,
    res.data?.products, res.data?.items, res.data?.list,
    res.result?.products, res.result?.items, res.standard?.products
  ];
  for (const list of candidates) {
    if (Array.isArray(list) && list.length > 0) return list;
  }
  return [];
}

function extractProductName(item, fallback = "") {
  if (!item || typeof item !== "object") return fallback;
  for (const k of ["name", "productName", "itemName", "goodsName", "prdtNm", "title"]) {
    if (typeof item[k] === "string" && item[k].trim()) return item[k].trim();
  }
  return fallback;
}

function extractStoresFromResponse(res) {
  if (!res) return [];
  if (Array.isArray(res)) return res;
  if (typeof res !== "object") return [];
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
  if (val === undefined || val === null || val === "") return null;
  if (typeof val === "number") return Number.isFinite(val) ? Math.round(val) : null;
  if (typeof val === "boolean") return val ? 1 : 0;
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (!trimmed) return null;
    const m = trimmed.match(/\d+/);
    if (m) return parseInt(m[0], 10);
    if (/재고\s*있음|보유|가능|in\s*stock/i.test(trimmed) && !/없음|품절|불가/i.test(trimmed)) return 1;
    return 0;
  }
  if (typeof val === "object") {
    for (const nk of ["realStockQuantity", "stockQuantity", "quantity", "qty", "count", "stock", "remainQty", "available"]) {
      if (nk in val) {
        const parsed = parseNumericQty(val[nk]);
        if (parsed !== null) return parsed;
      }
    }
  }
  return null;
}

function extractStockQty(st) {
  if (!st || typeof st !== "object") return 0;
  const keys = [
    "realStockQuantity", "stockQuantity", "realStockQty", "stockQty", "realStock",
    "availableStock", "availableQty", "remainQty", "stock", "qty", "quantity", "count"
  ];
  for (const k of keys) {
    if (k in st) {
      const parsed = parseNumericQty(st[k]);
      if (parsed !== null) return parsed;
    }
  }
  if (st.inStock === true || st.hasStock === true || st.isStock === true) return 1;
  return 0;
}

function isNameStrongMatch(wish, candidateName) {
  const target = buildSafeKeyword(wish).toLowerCase().replace(/\s+/g, "");
  const cand = cleanProductName(candidateName).toLowerCase().replace(/\s+/g, "");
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

function ingestIntoStoreMap(storeMap, payload, wish, point) {
  const prodName = extractProductName(payload?.product, wish.name) || wish.name;
  const stores = extractStoresFromResponse(payload);
  let stockedCount = 0;

  for (const st of stores) {
    const qty = extractStockQty(st);
    if (qty <= 0) continue;
    stockedCount++;

    const storeName = String(st.storeName || st.name || st.branchName || st.storeNm || st.shopName || "GS25 매장").trim();
    const address = String(st.address || st.addr || st.roadAddress || st.roadAddr || st.jibunAddress || st.fullAddress || point.label || "").trim();
    const rawCode = st.storeCode ?? st.code ?? st.storeId ?? st.branchCode ?? st.id;
    const code = rawCode !== undefined && rawCode !== null && String(rawCode).trim() !== ""
      ? String(rawCode).trim()
      : `${storeName}_${address}`;

    const props = Array.isArray(st.propertyNames) ? st.propertyNames : [];
    const isLiquorSpecial = props.some((p) => String(p).includes("양주") || String(p).includes("와인특화"));
    const hasWine25 = props.some((p) => String(p).includes("와인25"));
    const coordsInfo = extractStoreCoords(st, point);

    if (!storeMap[code]) {
      storeMap[code] = {
        storeCode: code,
        storeName,
        address,
        phone: String(st.phone || st.tel || st.phoneNumber || "").trim(),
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
        storeMap[code].lat = coordsInfo.lat;
        storeMap[code].lng = coordsInfo.lng;
        storeMap[code].isApproxCoord = false;
      } else if ((storeMap[code].lat === null || storeMap[code].lat === undefined) && coordsInfo.lat !== null) {
        storeMap[code].lat = coordsInfo.lat;
        storeMap[code].lng = coordsInfo.lng;
        storeMap[code].isApproxCoord = coordsInfo.isApprox;
      }
      if (isLiquorSpecial) storeMap[code].isLiquorSpecial = true;
      if (hasWine25) storeMap[code].hasWine25 = true;
    }

    const existing = storeMap[code].items[wish.id];
    const mergedQty = existing ? Math.max(Number(existing.qty) || 0, qty) : qty;

    storeMap[code].items[wish.id] = {
      wishId: wish.id,
      wishName: wish.name,
      productName: prodName,
      qty: mergedQty,
      targetPrice: wish.targetPrice
    };
  }

  return stockedCount;
}

async function main() {
  const startedAt = Date.now();
  const mcp = new McpClient(MCP_ENDPOINT);
  await mcp.connect(true);

  const wishlist = DEFAULT_WISHLIST.filter((w) => w.enabled).map((w) => ({ ...w }));
  for (const w of wishlist) {
    if (!w.itemCode) {
      try {
        const res = await mcp.callTool("search_products", { service: "gs25", keyword: buildSafeKeyword(w), limit: 8 }, 0);
        const items = extractProductArray(res);
        const matched = items.find((it) => isNameStrongMatch(w, extractProductName(it, "")));
        if (matched) {
          const code = String(matched.itemCode || matched.code || matched.sku || "").trim();
          if (code) w.itemCode = code;
        }
      } catch (_) {}
      await sleep(150);
    }
  }

  const points = [];
  for (const region of REGIONS) {
    points.push(...generateRegionGridPoints(region, GRID_STEP_KM));
  }

  const storeMap = {};
  let totalSteps = 0;
  let successPoints = 0;
  let saturatedSplits = 0;
  let failedPoints = 0;

  for (const wish of wishlist) {
    const kw = buildSafeKeyword(wish);
    for (const point of points) {
      totalSteps++;
      const locationQuery = String(point.queryLocation || point.label || "서울").trim();
      const coords = point.isGrid && Number.isFinite(point.lat) && Number.isFinite(point.lng)
        ? { lat: point.lat, lng: point.lng }
        : null;

      try {
        const { payload, args, usedLimit } = await mcp.checkInventorySmart(
          "gs25",
          kw,
          locationQuery,
          wish.itemCode,
          MAX_STORE_LIMIT,
          coords
        );
        successPoints++;
        ingestIntoStoreMap(storeMap, payload, wish, point);

        const stores = extractStoresFromResponse(payload);
        const usedCoordParam = ("lat" in args) || ("latitude" in args);
        if (usedCoordParam && coords && stores.length >= usedLimit && point.stepLat && point.stepLng) {
          saturatedSplits++;
          const qLat = point.stepLat * 0.25;
          const qLng = point.stepLng * 0.25;
          const subOffsets = [
            { tag: "NW", lat: coords.lat + qLat, lng: coords.lng - qLng },
            { tag: "NE", lat: coords.lat + qLat, lng: coords.lng + qLng },
            { tag: "SW", lat: coords.lat - qLat, lng: coords.lng - qLng },
            { tag: "SE", lat: coords.lat - qLat, lng: coords.lng + qLng }
          ];
          for (const sub of subOffsets) {
            try {
              const subCoords = { lat: Number(sub.lat.toFixed(5)), lng: Number(sub.lng.toFixed(5)) };
              const subRes = await mcp.checkInventorySmart("gs25", kw, locationQuery, wish.itemCode, MAX_STORE_LIMIT, subCoords);
              ingestIntoStoreMap(storeMap, subRes.payload, wish, { ...point, label: `${point.label} > ${sub.tag}` });
            } catch (_) {}
            await sleep(160);
          }
        }
      } catch (err) {
        failedPoints++;
        console.warn(`[WARN] ${wish.name} @ ${point.label}: ${err?.message || err}`);
      }

      if (totalSteps % 50 === 0) {
        console.log(
          `[SCAN-2KM] 진행 ${totalSteps}건 | 성공 ${successPoints} | 포화4분할 ${saturatedSplits} | 실패 ${failedPoints} | 탐지매장 ${Object.keys(storeMap).length}`
        );
      }
      await sleep(STEP_DELAY_MS);
    }
  }

  const finishedAt = Date.now();
  const snapshot = {
    lastScanAt: finishedAt,
    updatedAt: finishedAt,
    generatedAt: new Date(finishedAt).toISOString(),
    scanMode: "ULTRA_2KM_SATURATED_4SPLIT_MCP_SEQUENTIAL",
    gridStepKm: GRID_STEP_KM,
    stats: {
      totalSteps,
      successPoints,
      saturatedSplits,
      failedPoints,
      storeCount: Object.keys(storeMap).length,
      elapsedSec: Math.round((finishedAt - startedAt) / 1000)
    },
    storeMap
  };

  await fs.writeFile(path.resolve(process.cwd(), "snapshot.json"), JSON.stringify(snapshot, null, 2), "utf8");
  console.log(
    `[DONE] snapshot.json 저장 완료 (매장 ${Object.keys(storeMap).length}곳, 포화 4분할 ${saturatedSplits}회, 소요 ${snapshot.stats.elapsedSec}초)`
  );
}

main().catch((err) => {
  console.error("[FATAL]", err);
  process.exit(1);
});
