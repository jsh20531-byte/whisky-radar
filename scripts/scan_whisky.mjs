/**
 * GS25 위스키 재고 격자 스캔 스크립트 (포화 격자 자동 4분할 반영)
 * 실행: node scripts/scan_whisky.mjs
 */
import fs from "node:fs/promises";
import path from "node:path";

const DEFAULT_API_URL =
  process.env.GS25_INVENTORY_API_URL ||
  "https://mcp.gs25.example.com/api/inventory/check"; // 실제 사용 엔드포인트로 교체 가능

const STORE_LIMIT = 20;
const MAX_SPLIT_DEPTH = 2; // 1차 4분할(최대 4개), 필요 시 2차 4분할(최대 16개)
const CONCURRENCY = 6;
const REQUEST_TIMEOUT_MS = 12000;

const WHISKY_TARGETS = [
  { code: "MACALLAN_110_PROOF", name: "맥캘란 셰리 오크 110 프루프", keywords: ["맥캘란 110", "110 프루프"] },
];

// 수도권 주요 권역 시드 격자 (서울·김포·일산·파주·인천)
// stepLat / stepLng 는 격자 반경/간격 단위(4분할 시 절반씩 축소)
const SEED_CELLS = [
  // 서울
  { region: "서울", zone: "강남·서초", label: "강남역", lat: 37.4979, lng: 127.0276, dLat: 0.014, dLng: 0.018 },
  { region: "서울", zone: "강남·서초", label: "역삼·선릉", lat: 37.5006, lng: 127.0365, dLat: 0.014, dLng: 0.018 },
  { region: "서울", zone: "강남·서초", label: "삼성·봉은사", lat: 37.5145, lng: 127.0595, dLat: 0.014, dLng: 0.018 },
  { region: "서울", zone: "강남·서초", label: "교대·서초", lat: 37.4934, lng: 127.0143, dLat: 0.014, dLng: 0.018 },
  { region: "서울", zone: "송파·강동", label: "잠실·석촌", lat: 37.5133, lng: 127.1001, dLat: 0.015, dLng: 0.020 },
  { region: "서울", zone: "송파·강동", label: "문정·가락", lat: 37.4859, lng: 127.1225, dLat: 0.015, dLng: 0.020 },
  { region: "서울", zone: "송파·강동", label: "천호·길동", lat: 37.5385, lng: 127.1237, dLat: 0.015, dLng: 0.020 },
  { region: "서울", zone: "도심·강북", label: "종로·을지로", lat: 37.5665, lng: 126.9850, dLat: 0.015, dLng: 0.020 },
  { region: "서울", zone: "도심·강북", label: "용산·이태원", lat: 37.5326, lng: 126.9900, dLat: 0.015, dLng: 0.020 },
  { region: "서울", zone: "도심·강북", label: "성수·건대", lat: 37.5445, lng: 127.0560, dLat: 0.015, dLng: 0.020 },
  { region: "서울", zone: "서부·여의도", label: "여의도", lat: 37.5219, lng: 126.9245, dLat: 0.015, dLng: 0.020 },
  { region: "서울", zone: "서부·여의도", label: "홍대·합정", lat: 37.5563, lng: 126.9236, dLat: 0.015, dLng: 0.020 },
  { region: "서울", zone: "서부·여의도", label: "마곡·발산", lat: 37.5602, lng: 126.8260, dLat: 0.016, dLng: 0.022 },

  // 김포 (하성면·통진·양촌·대곶·장기·운양·구래·사우·풍무·고촌 등)
  { region: "김포", zone: "김포북부", label: "하성면", lat: 37.7058, lng: 126.5882, dLat: 0.022, dLng: 0.030 },
  { region: "김포", zone: "김포북부", label: "통진읍", lat: 37.6945, lng: 126.5975, dLat: 0.020, dLng: 0.028 },
  { region: "김포", zone: "김포중부", label: "양촌·구래", lat: 37.6461, lng: 126.6254, dLat: 0.018, dLng: 0.024 },
  { region: "김포", zone: "김포중부", label: "장기·운양", lat: 37.6435, lng: 126.6785, dLat: 0.016, dLng: 0.022 },
  { region: "김포", zone: "김포남부", label: "사우·걸포", lat: 37.6195, lng: 126.7155, dLat: 0.016, dLng: 0.022 },
  { region: "김포", zone: "김포남부", label: "풍무·고촌", lat: 37.6068, lng: 126.7475, dLat: 0.018, dLng: 0.024 },

  // 일산
  { region: "일산", zone: "일산동구", label: "정발산·장항", lat: 37.6584, lng: 126.7735, dLat: 0.016, dLng: 0.022 },
  { region: "일산", zone: "일산서구", label: "주엽·대화", lat: 37.6701, lng: 126.7615, dLat: 0.016, dLng: 0.022 },

  // 파주
  { region: "파주", zone: "파주남부", label: "운정신도시", lat: 37.7176, lng: 126.7642, dLat: 0.020, dLng: 0.026 },
  { region: "파주", zone: "파주중부", label: "금촌·문산", lat: 37.7602, lng: 126.7748, dLat: 0.024, dLng: 0.032 },

  // 인천
  { region: "인천", zone: "인천내륙", label: "부평·계양", lat: 37.4985, lng: 126.7225, dLat: 0.018, dLng: 0.024 },
  { region: "인천", zone: "인천경제자유구역", label: "송도·청라", lat: 37.3925, lng: 126.6430, dLat: 0.022, dLng: 0.028 }
];

function parseQty(raw) {
  if (typeof raw === "number") return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 0;
  if (typeof raw === "boolean") return raw ? 1 : 0;
  if (typeof raw === "string") {
    const matched = raw.match(/\d+/);
    return matched ? parseInt(matched[0], 10) : 0;
  }
  if (raw && typeof raw === "object") {
    return parseQty(raw.qty ?? raw.quantity ?? raw.stock ?? raw.count ?? raw.ea ?? 0);
  }
  return 0;
}

function splitCellIntoFour(cell) {
  const halfLat = cell.dLat / 2;
  const halfLng = cell.dLng / 2;
  const offsets = [
    { suffix: "NW", dLatSign: +1, dLngSign: -1 },
    { suffix: "NE", dLatSign: +1, dLngSign: +1 },
    { suffix: "SW", dLatSign: -1, dLngSign: -1 },
    { suffix: "SE", dLatSign: -1, dLngSign: +1 }
  ];

  return offsets.map((o) => ({
    region: cell.region,
    zone: cell.zone,
    label: `${cell.label}·${o.suffix}`,
    lat: Number((cell.lat + o.dLatSign * (halfLat / 2)).toFixed(6)),
    lng: Number((cell.lng + o.dLngSign * (halfLng / 2)).toFixed(6)),
    dLat: halfLat,
    dLng: halfLng,
    depth: (cell.depth || 0) + 1
  }));
}

async function fetchInventoryAtPoint(cell, whisky) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  try {
    const res = await fetch(DEFAULT_API_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json"
      },
      body: JSON.stringify({
        lat: cell.lat,
        lng: cell.lng,
        storeLimit: STORE_LIMIT,
        whiskyCode: whisky.code,
        whiskyName: whisky.name,
        keywords: whisky.keywords,
        regionHint: `${cell.region} ${cell.label}`
      }),
      signal: controller.signal
    });

    if (!res.ok) {
      return { stores: [], saturated: false, error: `HTTP ${res.status}` };
    }

    const data = await res.json();
    const rawList = Array.isArray(data)
      ? data
      : Array.isArray(data?.stores)
      ? data.stores
      : Array.isArray(data?.items)
      ? data.items
      : Array.isArray(data?.branches)
      ? data.branches
      : Array.isArray(data?.data?.stores)
      ? data.data.stores
      : [];

    const saturated = rawList.length >= STORE_LIMIT;

    const stores = rawList
      .map((item) => {
        const qty = parseQty(
          item?.qty ?? item?.quantity ?? item?.stock ?? item?.stockQty ?? item?.count ?? item?.inStock
        );
        const storeName = String(
          item?.storeName ?? item?.storeNm ?? item?.branchName ?? item?.name ?? ""
        ).trim();
        const address = String(
          item?.address ?? item?.roadAddr ?? item?.lotAddr ?? item?.addr ?? ""
        ).trim();
        const lat = Number(item?.lat ?? item?.y ?? cell.lat);
        const lng = Number(item?.lng ?? item?.x ?? cell.lng);
        const storeId = String(
          item?.storeId ?? item?.storeCd ?? item?.id ?? `${storeName}__${address}`
        ).trim();

        return {
          storeId,
          storeName,
          address,
          region: item?.region || cell.region,
          zone: item?.zone || cell.zone,
          lat: Number.isFinite(lat) ? lat : cell.lat,
          lng: Number.isFinite(lng) ? lng : cell.lng,
          qty
        };
      })
      .filter((s) => s.storeName && s.qty > 0);

    return { stores, saturated, error: null };
  } catch (err) {
    return {
      stores: [],
      saturated: false,
      error: err?.name === "AbortError" ? "TIMEOUT" : String(err?.message || err)
    };
  } finally {
    clearTimeout(timer);
  }
}

async function runPool(tasks, concurrency = CONCURRENCY) {
  const results = [];
  let cursor = 0;

  async function worker() {
    while (cursor < tasks.length) {
      const idx = cursor++;
      results[idx] = await tasks[idx]();
    }
  }

  const workers = Array.from({ length: Math.min(concurrency, tasks.length) }, () => worker());
  await Promise.all(workers);
  return results;
}

async function main() {
  const startedAt = new Date();
  const storeMap = new Map();
  let saturatedSplits = 0;
  let scannedTasks = 0;
  let errorCount = 0;

  // 포화 격자 4분할을 재귀적으로 처리하는 큐 기반 스캔
  const queue = SEED_CELLS.map((c) => ({ ...c, depth: 0 }));
  const visitedKeys = new Set();

  while (queue.length > 0) {
    const batch = queue.splice(0, queue.length);
    const tasks = [];

    for (const cell of batch) {
      const cellKey = `${cell.lat.toFixed(5)}_${cell.lng.toFixed(5)}_d${cell.depth}`;
      if (visitedKeys.has(cellKey)) continue;
      visitedKeys.add(cellKey);

      for (const whisky of WHISKY_TARGETS) {
        tasks.push(async () => {
          scannedTasks += 1;
          const res = await fetchInventoryAtPoint(cell, whisky);

          if (res.error) {
            errorCount += 1;
          }

          if (res.saturated && cell.depth < MAX_SPLIT_DEPTH) {
            saturatedSplits += 1;
            const children = splitCellIntoFour(cell);
            queue.push(...children);
          }

          for (const st of res.stores) {
            let entry = storeMap.get(st.storeId);
            if (!entry) {
              entry = {
                id: st.storeId,
                name: st.storeName,
                address: st.address,
                region: st.region,
                zone: st.zone,
                lat: st.lat,
                lng: st.lng,
                whiskies: {}
              };
              storeMap.set(st.storeId, entry);
            }

            // 동일 매장·동일 위스키가 여러 분할 격자에서 겹칠 경우 최대치/최신값 반영
            const prevQty = entry.whiskies[whisky.name] || 0;
            entry.whiskies[whisky.name] = Math.max(prevQty, st.qty);
          }
        });
      }
    }

    await runPool(tasks, CONCURRENCY);
    console.log(
      `[GRID] 누적 조회 ${scannedTasks}건 | 포화 4분할 ${saturatedSplits}회 | 대기 격자 ${queue.length}개 | 탐지 매장 ${storeMap.size}곳`
    );
  }

  const stores = Array.from(storeMap.values())
    .map((s) => {
      const totalQty = Object.values(s.whiskies).reduce((acc, n) => acc + n, 0);
      const whiskyList = Object.entries(s.whiskies).map(([name, qty]) => ({ name, qty }));
      return {
        ...s,
        totalQty,
        whiskyList
      };
    })
    .filter((s) => s.totalQty > 0)
    .sort((a, b) => b.totalQty - a.totalQty);

  const totalBottles = stores.reduce((sum, s) => sum + s.totalQty, 0);
  const finishedAt = new Date();

  const snapshot = {
    generatedAt: finishedAt.toISOString(),
    startedAt: startedAt.toISOString(),
    scanMode: "GRID_SATURATED_4SPLIT",
    storeLimit: STORE_LIMIT,
    maxSplitDepth: MAX_SPLIT_DEPTH,
    stats: {
      scannedTasks,
      saturatedSplits,
      errorCount,
      storeCount: stores.length,
      totalBottles
    },
    stores
  };

  const outPath = path.resolve(process.cwd(), "snapshot.json");
  await fs.writeFile(outPath, JSON.stringify(snapshot, null, 2), "utf8");
  console.log(
    `[DONE] snapshot.json 저장 완료 (매장 ${stores.length}곳, 총 ${totalBottles}병, 포화 4분할 ${saturatedSplits}회)`
  );
}

main().catch((err) => {
  console.error("[FATAL]", err);
  process.exit(1);
});
